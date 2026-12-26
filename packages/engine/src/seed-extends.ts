import { parse, type ParseError, printParseErrorCode } from 'jsonc-parser';

import type { Canon } from './canon.ts';
import type { Finding } from './findings.ts';
import type { Repo } from './repo.ts';
import type { SeedSpec } from './rule-settings.ts';

/** The canon file with the gitleaks rules: the gitleaks seed connects it. */
export const GITLEAKS_CANON = '.gitleaks.canon.toml';

const NOT_PARSED_TAIL = 'cannot tell whether it extends the canon';

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const notParsed = (format: string, reason: string, command: string) =>
	`does not parse as ${format} (${reason}) — ${command} ${NOT_PARSED_TAIL}`;

const firstLine = (text: string): string => text.split('\n')[0] ?? '';

// A record key as gitleaks finds it: case does not matter, and with several spellings the one that comes first in
// ASCII wins (measured on gitleaks 8.30.1: `EXTEND` before `Extend`, `Extend` before `extend`;
// the other spellings are silently dropped).
function keyOf(table: Record<string, unknown>, name: string): unknown {
	const key = Object.keys(table)
		.filter((k) => k.toLowerCase() === name)
		.sort()[0];
	return key === undefined ? undefined : table[key];
}

// Strings that gitleaks (viper, strconv.ParseBool) reads as a boolean; an empty string is false.
const TRUE_STRINGS = new Set(['1', 't', 'T', 'TRUE', 'true', 'True']);
const FALSE_STRINGS = new Set(['0', 'f', 'F', 'FALSE', 'false', 'False', '']);

// useDefault as a boolean: absent is false, a boolean as is, a number is true unless zero, a string by ParseBool;
// an unclear string and anything else — undefined.
function readBool(value: unknown): boolean | undefined {
	if (value === undefined) return false;
	if (typeof value === 'boolean') return value;
	if (typeof value === 'number') return value !== 0;
	if (typeof value !== 'string') return undefined;
	if (TRUE_STRINGS.has(value)) return true;
	return FALSE_STRINGS.has(value) ? false : undefined;
}

// The gitleaks seed: the canon is connected when extend.path points to the canon rules file. useDefault = true
// does not do, even together with path: gitleaks does not load such a config. Keys and booleans are read as
// gitleaks (viper) does, as measured: key case does not matter, useDefault may be a string or a
// number, and an unclear string or an array is a config that gitleaks does not load.
function readGitleaks(text: string, command: string): string | undefined {
	let data: unknown;
	try {
		data = Bun.TOML.parse(text);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return notParsed('TOML', firstLine(reason), command);
	}
	const extend = isRecord(data) ? keyOf(data, 'extend') : undefined;
	const rawDefault = isRecord(extend) ? keyOf(extend, 'usedefault') : undefined;
	const useDefault = readBool(rawDefault);
	if (useDefault === undefined) {
		return `[extend] useDefault = ${JSON.stringify(rawDefault)} is not a boolean — gitleaks refuses to load the config`;
	}
	if (useDefault) {
		return `[extend] must set path = "${GITLEAKS_CANON}" in place of useDefault = true — the canon ruleset already extends the default one, and gitleaks refuses a config that sets both`;
	}
	const path = isRecord(extend) ? keyOf(extend, 'path') : undefined;
	if (typeof path === 'string' && path.replace(/^(\.\/)+/, '') === GITLEAKS_CANON) return undefined;
	return `[extend] path must be "${GITLEAKS_CANON}" — without it the canon ruleset does not apply`;
}

// Entries of top-level extends: a string is one entry, an array is its strings, anything else is none.
function readExtends(text: string, command: string): string[] | string {
	const errors: ParseError[] = [];
	const data: unknown = parse(text.replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true });
	const first = errors[0];
	if (first) {
		return notParsed(
			'JSON with comments',
			`${printParseErrorCode(first.error)} at offset ${first.offset}`,
			command,
		);
	}
	const value = isRecord(data) ? data['extends'] : undefined;
	if (typeof value === 'string') return [value];
	if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
	return [];
}

function jsonSeed(pattern: RegExp, message: string): SeedCheck {
	return (text, command) => {
		const entries = readExtends(text, command);
		if (typeof entries === 'string') return entries;
		return entries.some((entry) => pattern.test(entry)) ? undefined : message;
	};
}

// A module seed: the canon is connected when the whole package is in a static import or re-export.
// A subpath, a dynamic import, require and a type-only import do not count.
function moduleSeed(pkg: string, message: string): SeedCheck {
	return (text, command) => {
		let imports: ReturnType<Bun.Transpiler['scanImports']>;
		try {
			imports = new Bun.Transpiler({ loader: 'ts' }).scanImports(text);
		} catch (error) {
			// Several parse errors come as an AggregateError with no reason in the text. BuildMessage is not an Error.
			const first: unknown = error instanceof AggregateError ? error.errors[0] : error;
			const { message: reason } = first as { message: string };
			return notParsed('TypeScript', firstLine(reason), command);
		}
		const linked = imports.some((i) => i.kind === 'import-statement' && i.path === pkg);
		return linked ? undefined : message;
	};
}

/** Reads the seed text: undefined — the canon is connected, a string — the finding text; command — canon command. */
export type SeedCheck = (text: string, command: string) => string | undefined;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Reading a seed by its description from the canon settings. */
export function seedCheck(spec: SeedSpec): SeedCheck {
	if (spec.kind === 'gitleaks') return readGitleaks;
	if (spec.kind === 'module-import') return moduleSeed(spec.package, spec.message);
	return jsonSeed(new RegExp(`(^|/)${escapeRegExp(spec.package)}/`), spec.message);
}

// A report-only rule: the seed is in place but does not connect the canon. Seeds come from the canon settings
// (`rules.canon-not-extended.seeds`); it walks the canon files, not the seed keys: a file not in the canon means
// nothing to check. A dest and its satisfiedBy substitutes are read, each only if it has its own entry in seeds.
// A missing seed is reported by file-missing. The command name in the finding text comes from the canon settings.
export function checkSeedExtends(
	repo: Repo,
	canon: Canon,
	seeds: Readonly<Record<string, SeedSpec>>,
): Finding[] {
	const { command } = canon.settings;
	const findings: Finding[] = [];
	for (const { dest, satisfiedBy = [] } of canon.files) {
		for (const path of [dest, ...satisfiedBy]) {
			// path is a name from the canon: only an own property is read, not a prototype key.
			const spec = Object.hasOwn(seeds, path) ? seeds[path] : undefined;
			if (!spec || !repo.paths.has(path)) continue;
			const read = seedCheck(spec);
			const text = repo.files.get(path);
			const message =
				text === undefined
					? `is not a readable file — ${command} ${NOT_PARSED_TAIL}`
					: read(text, command);
			if (message !== undefined) {
				findings.push({ code: 'canon-not-extended', target: path, file: path, message });
			}
		}
	}
	return findings;
}
