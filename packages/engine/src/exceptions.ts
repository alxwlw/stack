import type { CatalogState } from './catalogs.ts';
import type { Finding, FindingCode, FindingOf } from './findings.ts';
import { MOON_TOOLCHAINS } from './repo.ts';

// An exception from the consumer's settings file: an address and a mandatory reason; holds the findings at that
// address.
export interface Exception {
	file?: string;
	catalog?: string;
	name?: string;
	/** Finding code the exception is narrowed to; without the field — all findings at the address. */
	rule?: FindingCode;
	reason: string;
}

// Allowed exception addresses. exceptionSchema builds the schema from these shapes.
export const EXCEPTION_SHAPES = [['file'], ['catalog', 'name']] as const;

const ADDRESS_KEYS: string[] = [...new Set(EXCEPTION_SHAPES.flat())];

// Allowed keys of an entry: the address keys, rule and reason; any other key is a typo.
export const EXCEPTION_KEYS: readonly (keyof Exception)[] = [
	...new Set(EXCEPTION_SHAPES.flat()),
	'rule',
	'reason',
];

// JSON Schema fragment of one exception entry: a oneOf branch per shape, `not` forbids the address keys of other
// shapes. Assembled from EXCEPTION_KEYS and EXCEPTION_SHAPES so that the schema does not restate them by hand.
export function exceptionSchema(): Record<string, unknown> {
	const oneOf = EXCEPTION_SHAPES.map((shape) => {
		const own: readonly string[] = shape;
		return {
			required: [...shape],
			not: { anyOf: ADDRESS_KEYS.filter((k) => !own.includes(k)).map((k) => ({ required: [k] })) },
		};
	});
	return {
		type: 'object',
		additionalProperties: false,
		properties: Object.fromEntries(
			EXCEPTION_KEYS.map((k) => [
				k,
				k === 'rule' ? { enum: [...SUPPRESSIBLE] } : { type: 'string', minLength: 1 },
			]),
		),
		required: ['reason'],
		oneOf,
	};
}

// Text of the problem of one entry of the consumer's settings file, or undefined if the entry is valid. Order: the
// entry is an object, keys are known, a reason is there and is a non-empty string, rule is a code of SUPPRESSIBLE,
// address shape. A shape is allowed if all keys of one shape are non-empty strings and the other address keys are
// absent.
export function exceptionProblem(raw: unknown): string | undefined {
	// The entry came from JSON: a string, an array or null is not an Exception, whatever the type promises.
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
		return `exception must be an object: ${JSON.stringify(raw)}`;
	}
	const e = raw as Record<string, unknown>;
	const unknownKey = Object.keys(e).find((k) => !(EXCEPTION_KEYS as readonly string[]).includes(k));
	if (unknownKey !== undefined) {
		return `exception has unknown key ${JSON.stringify(unknownKey)}, expected one of: ${EXCEPTION_KEYS.join(', ')}: ${JSON.stringify(e)}`;
	}
	if (e.reason === undefined) return `exception is missing "reason": ${JSON.stringify(e)}`;
	if (typeof e.reason !== 'string' || e.reason === '') {
		return `exception "reason" must be a non-empty string: ${JSON.stringify(e)}`;
	}
	if (e.rule !== undefined && !SUPPRESSIBLE.some((code) => code === e.rule)) {
		return `exception "rule" must be one of: ${SUPPRESSIBLE.join(', ')}: ${JSON.stringify(e)}`;
	}
	const present = (v: unknown): boolean => v !== undefined;
	const nonEmpty = (v: unknown): boolean => typeof v === 'string' && v !== '';
	const fits = (keys: readonly string[]): boolean =>
		keys.every((k) => nonEmpty(e[k])) &&
		ADDRESS_KEYS.every((k) => keys.includes(k) || !present(e[k]));
	if (!EXCEPTION_SHAPES.some((shape) => fits(shape))) {
		return `an exception must address either "file" or a "catalog"+"name" pair: ${JSON.stringify(e)}`;
	}
	return undefined;
}

// What in a finding an exception can address: a file, a catalog entry or a package name.
export type Address = { file: string } | { catalog: string; name: string } | { name: string };

// A finding held by an exception.
export type Held<F extends Finding = Finding> = F & { suppressedBy: Exception };

// The only place where a finding code meets an address. An entry for a new code is mandatory:
// without it tsc is red. 'unsuppressible' — no exception suppresses the finding.
const ADDRESS: { [C in FindingCode]: ((f: FindingOf<C>) => Address) | 'unsuppressible' } = {
	'file-drift': (f) => ({ file: f.file }),
	'file-missing': (f) => ({ file: f.file }),
	'catalog-drift': (f) => ({ catalog: f.catalog, name: f.name }),
	'catalog-missing': (f) => ({ catalog: f.catalog, name: f.name }),
	'catalog-unused': (f) => ({ catalog: f.catalog, name: f.name }),
	'inline-version': (f) => ({ name: f.name }),
	// The address is the foreign catalog (`default` for `catalog:`), not the canon entry: the exception holds both the
	// reference and the entry there, but not the drift of the canon entry of the same package. For an `overrides` entry
	// the address is the file: it changes the version for the whole graph, and a foreign catalog's exception (a reference
	// to it or an entry in it) must not hide it.
	'catalog-source': (f) => ('file' in f ? { file: f.file } : { catalog: f.catalog, name: f.name }),
	// The minimumReleaseAge key in pnpm-workspace.yaml; an exception by file holds both writing the key and the report
	// that the value is too small.
	'release-age': (f) => ({ file: f.file }),
	// If a package is held at its version, neither its catalog entry nor its release-age exclusion is pushed.
	'release-age-exclude': (f) => ({ catalog: 'dev', name: f.name }),
	// packageManager in package.json follows from the decision about .prototools: one exception on
	// .prototools holds both symptoms.
	'package-manager': () => ({ file: '.prototools' }),
	'engines-node': 'unsuppressible',
	'renovate-preset': 'unsuppressible',
	'dependabot-config': 'unsuppressible',
	// A version in moon toolchains is a second pin over .prototools; an exception holds it by file.
	'moon-toolchain-version': () => ({ file: MOON_TOOLCHAINS }),
	// moon 2 does not read a file under the moon 1 name; an exception holds the finding by file.
	'moon-v1-toolchain': (f) => ({ file: f.file }),
	// The default branch in the moon workspace; an exception on the found path holds both the drift and the report.
	'moon-default-branch': (f) => ({ file: f.file }),
	// Copies of toolchain pins — the address is the Dockerfile or workflow itself.
	'toolchain-pin': (f) => ({ file: f.file }),
	// An action input in a workflow — the address is the workflow itself.
	'action-input-pin': (f) => ({ file: f.file }),
	// The seed belongs to the repository: an exception by file holds the "canon is not extended" finding.
	'canon-not-extended': (f) => ({ file: f.file }),
	// Broken markers or an unreadable path of a canon block: the address is that path, as for its file-drift.
	'canon-block': (f) => ({ file: f.file }),
	'unreadable-file': 'unsuppressible',
	'stale-exception': 'unsuppressible',
	// The exception for peers findings is the baseline itself; to opt out of the gate, remove the group from with.
	'peer-dependency': 'unsuppressible',
	'stale-peer-baseline': 'unsuppressible',
	'peers-unavailable': 'unsuppressible',
	// The exception for repo-rules findings is the baseline itself; to opt out of the gate, remove the group from with.
	'repo-rules-violation': 'unsuppressible',
	'stale-repo-rules-baseline': 'unsuppressible',
	'repo-rules-unavailable': 'unsuppressible',
	// guardrails findings are tool output over the repository; to opt out of the gate, remove the group from with.
	'guardrails-violation': 'unsuppressible',
	'guardrails-unavailable': 'unsuppressible',
	// Workflow hygiene is the presence of keys in a file; to opt out of the gate, remove the group from with.
	'workflow-hygiene': 'unsuppressible',
};

/** Finding codes an exception can hold, in ADDRESS order: the `rule` field is limited to them. */
export const SUPPRESSIBLE: readonly FindingCode[] = (
	Object.entries(ADDRESS) as [FindingCode, unknown][]
)
	.filter(([, entry]) => entry !== 'unsuppressible')
	.map(([code]) => code);

export function addressOf(f: Finding): Address | undefined {
	const entry = ADDRESS[f.code];
	if (entry === 'unsuppressible') return undefined;
	// TS does not link a finding code to a table entry (a correlated union): the table type already
	// guarantees that the entry of each code accepts a finding of that code.
	return (entry as (f: Finding) => Address)(f);
}

export function covers(e: Exception, f: Finding): boolean {
	const a = addressOf(f);
	if (!a) return false;
	if (e.rule !== undefined && e.rule !== f.code) return false;
	if (e.file != null) return 'file' in a && a.file === e.file;
	// A catalog+name exception suppresses not only its catalog entry but also the inline-version of the same package in
	// any package.json: a package held at its version is declared directly, not through catalog:, and one justification
	// covers both symptoms of one cause (fixtures/node: knip).
	return 'name' in a && a.name === e.name && (!('catalog' in a) || a.catalog === e.catalog);
}

// Codes by which a narrowed exception holds a catalog entry, and with it the image tag, in this state. A finding with
// that code may not exist (no entry and it is not needed; an unneeded entry under an anchor). Where the answer is
// unknown (`pnpm-workspace.yaml` or package.json exists but does not parse), the code of every possible answer fits.
function entryCodes({ present, needed }: CatalogState): FindingCode[] {
	const codes: FindingCode[] = [];
	if (present !== true) codes.push('catalog-missing');
	if (present !== false && needed !== false) codes.push('catalog-drift');
	if (present !== false && needed !== true) codes.push('catalog-unused');
	return codes;
}

/**
 * Whether the set holds the file itself or the catalog entry itself: a narrowed exception holds them only with a code
 * that fits their state in the repository: no file — `file-missing`, there is one — `file-drift`; for a catalog entry —
 * one of entryCodes. An exception without `rule` holds in any state.
 */
export function holdsItem(
	exceptions: readonly Exception[],
	item: { file: string; present: boolean } | ({ catalog: string; name: string } & CatalogState),
): boolean {
	const codes = 'file' in item ? [item.present ? 'file-drift' : 'file-missing'] : entryCodes(item);
	return exceptions.some((e) => {
		if (e.rule !== undefined && !codes.includes(e.rule)) return false;
		return 'file' in item
			? e.file === item.file
			: e.catalog === item.catalog && e.name === item.name;
	});
}

export function isHeld<F extends Finding>(f: F): f is Held<F> {
	return f.suppressedBy !== undefined;
}

// The only place where an exception is matched to a finding — for check and for sync. Here too an
// exception without a finding becomes stale-exception: the canon has changed but the justification remained.
// sync takes only findings: what is held is not applied, otherwise the exception has nothing to cover
// after sync, and the next check turns red on stale-exception.
export function resolve<F extends Finding>(
	findings: F[],
	exceptions: readonly Exception[],
): { findings: (F | Held<F>)[]; stale: Finding[] } {
	// The only call of covers: the "finding × exception" matrix. resolve is called for the whole plan (check, sync), and
	// by the release-age-exclude rule over the planReleaseAge plan and by refsAfterMoves over the planCatalogMoves plan —
	// to find out whether a finding is held.
	const hits = findings.map((f) => exceptions.map((e) => covers(e, f)));
	const resolved = findings.map((f, i): F | Held<F> => {
		const at = hits[i]?.indexOf(true) ?? -1;
		const e = exceptions[at];
		return e ? { ...f, suppressedBy: e } : f;
	});
	const stale = exceptions
		.filter((_, j) => !hits.some((row) => row[j]))
		.map<Finding>((e) => ({
			code: 'stale-exception',
			target: e.file ?? `catalogs.${e.catalog}.${e.name}`,
			message:
				e.rule === undefined
					? `exception no longer covers anything: ${e.reason}`
					: `exception for "${e.rule}" no longer covers anything: ${e.reason}`,
		}));
	return { findings: resolved, stale };
}
