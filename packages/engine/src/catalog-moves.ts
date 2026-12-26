// Pairs "foreign catalog + canon package": package.json references to a package from a catalog in which the canon does
// not keep it, and the entry of the package there. sync moves a pair to the canon catalog as a whole (all references
// and the entry) or leaves it alone: all findings of a pair share one exception address, so resolve holds all or none.
import { type Document, isScalar, type YAMLMap } from 'yaml';

import type { Canon } from './canon.ts';
import {
	canonGroups,
	catalogEntry,
	type CatalogRef,
	catalogRef,
	catalogRefs,
	mapOf,
	orList,
	overrideEntries,
	overrideName,
	refsKnown,
	rootSpec,
	textOf,
} from './catalog-refs.ts';
import { type Exception, holdsItem, isHeld, resolve } from './exceptions.ts';
import { type Drift, type Finding, isDrift } from './findings.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';
import { deletable } from './yaml-delete.ts';

// A whole version or its beginning (`8`, `8.3`), optionally preceded by `^` or `~`.
const VERSION = /^[\^~]?(\d+)(?:\.(\d+)(?:\.\d+(?:[-+][\w.+-]+)?)?)?$/;

// Version line: the major, and for a zero major together with the minor; undefined — not a version, another range or
// `0` without a minor.
function lineOf(version: string): string | undefined {
	const [, major, minor] = VERSION.exec(version) ?? [];
	if (major !== '0') return major;
	return minor === undefined ? undefined : `0.${minor}`;
}

/** Same major; for 0.x also the same minor. Not a version and not a simple range (`^`, `~`) — false. */
export function sameLine(a: string, b: string): boolean {
	const line = lineOf(a);
	return line !== undefined && line === lineOf(b);
}

// The catalogs of pnpm-workspace.yaml with the path to each: `catalog` (its name is `default`), then `catalogs.<name>`
// in file order. A document whose top is not a map yields no catalogs.
function catalogsOf(repo: Repo): { catalog: string; at: string[]; map: YAMLMap }[] {
	const top = mapOf(repo.workspace?.contents, repo);
	const single = mapOf(top?.get('catalog', true), repo);
	const many = mapOf(top?.get('catalogs', true), repo);
	return [
		...(single === undefined ? [] : [{ catalog: 'default', at: ['catalog'], map: single }]),
		...(many?.items ?? []).flatMap(({ key, value }) => {
			const map = mapOf(value, repo);
			if (map === undefined || !isScalar(key)) return [];
			const catalog = String(key.value);
			return [{ catalog, at: ['catalogs', catalog], map }];
		}),
	];
}

// An entry of a canon package in a catalog where the canon does not keep it. path is its place in pnpm-workspace.yaml,
// own the canon groups that have this package.
interface ForeignEntry {
	catalog: string;
	name: string;
	version: string;
	path: string[];
	own: readonly string[];
}

function foreignEntries(
	repo: Repo,
	groups: ReadonlyMap<string, readonly string[]>,
): ForeignEntry[] {
	return catalogsOf(repo).flatMap(({ catalog, at, map }) =>
		map.items.flatMap(({ key, value }) => {
			if (!isScalar(key)) return [];
			const name = String(key.value);
			const own = groups.get(name);
			const version = textOf(value, repo);
			if (own === undefined || own.includes(catalog) || version === undefined) return [];
			return [{ catalog, name, version, path: [...at, name], own }];
		}),
	);
}

// Whether `overrides` depends on the pair: it changes the version for the whole graph, and such a pair is moved by
// hand. `$name` takes the reference of the root package.json: moving it would also change the version in overrides.
function inOverrides(repo: Repo, { catalog, name }: ForeignEntry): boolean {
	return overrideEntries(repo).some(({ key, value }) => {
		const from = value.startsWith('$') ? value.slice(1) : undefined;
		const spec = from === undefined ? value : rootSpec(repo, from);
		if (spec === undefined || catalogRef(spec) !== catalog) return false;
		return overrideName(key) === name || from === name;
	});
}

// Whether the moved reference will get the canon's entry. No, if the canon catalog is a YAML alias (it cannot be
// written into) or an exception holds the entry: it will not appear or will stay at its version. An exception narrowed
// to catalog-drift holds a missing entry too: else the unneeded one under it would go as extra and a second sync would
// move the pair.
function writable(
	repo: Repo,
	catalog: string,
	name: string,
	exceptions: readonly Exception[],
): boolean {
	const { version, shared } = catalogEntry(repo, catalog, name);
	const present = version === undefined ? undefined : true;
	return !shared && !holdsItem(exceptions, { catalog, name, present, needed: true });
}

// The canon catalog to which sync moves this entry's pair; undefined — the pair stays a report without an edit.
function targetOf(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
	entry: ForeignEntry,
	entries: readonly ForeignEntry[],
): string | undefined {
	const { catalog, name, version, path, own } = entry;
	const to = own[0] as string;
	// The entry has been read, so the file exists and is parsed.
	const doc = repo.workspace as Document;
	const text = repo.files.get(WORKSPACE_FILE) as string;
	// The `default` catalog is written with two keys: `catalog` and `catalogs.default`.
	const alone = entries.every((e) => e === entry || e.catalog !== catalog || e.name !== name);
	const moves =
		alone &&
		own.length === 1 &&
		refsKnown(repo) &&
		sameLine(version, String(canon.catalogs[to]?.[name])) &&
		deletable(doc, text, path) &&
		!inOverrides(repo, entry) &&
		writable(repo, to, name, exceptions);
	return moves ? to : undefined;
}

/**
 * Findings of all pairs: references first, then the entries of foreign catalogs. For a pair that sync will move they
 * carry an edit (Drift), for the others they do not.
 */
export function pairFindings(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): (Finding | Drift)[] {
	const groups = canonGroups(canon);
	const entries = foreignEntries(repo, groups);
	const moves = entries.map((e) => ({ ...e, to: targetOf(repo, canon, exceptions, e, entries) }));
	const out: (Finding | Drift)[] = [];
	for (const { catalog, name, file, section } of catalogRefs(repo)) {
		const own = groups.get(name);
		if (section === 'overrides' || own === undefined || own.includes(catalog)) continue;
		// The reference as written: `catalog:`, spaces around the name.
		const spec = String(Reflect.get(repo.packages.get(file)?.[section] as object, name));
		const finding: Finding = {
			code: 'catalog-source',
			target: `${file}:${name}`,
			message: `${name} is declared as "${spec}" instead of ${orList(own.map((g) => `catalog:${g}`))}`,
			catalog,
			name,
		};
		const to = moves.find((m) => m.catalog === catalog && m.name === name)?.to;
		if (to === undefined) out.push(finding);
		else {
			const value = `catalog:${to}`;
			const fix = `${file}: ${name} ${spec} → ${value}`;
			out.push({
				...finding,
				fix,
				change: { kind: 'json-set', file, path: [section, name], value },
			});
		}
	}
	for (const { catalog, name, version, path, own, to } of moves) {
		const finding: Finding = {
			code: 'catalog-source',
			target: `catalogs.${catalog}.${name}`,
			message: `${name} ${version} is also an entry of catalog "${catalog}": the canon keeps it in ${orList(own)}`,
			catalog,
			name,
		};
		if (to === undefined) out.push(finding);
		else {
			const fix = `catalog ${catalog}.${name}: ${version} → —`;
			out.push({ ...finding, fix, change: { kind: 'yaml-delete', file: WORKSPACE_FILE, path } });
		}
	}
	return out;
}

/**
 * Edits of all movable pairs: references in package.json and removal of the foreign catalog entry, code catalog-source.
 */
export function planCatalogMoves(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Drift[] {
	return pairFindings(repo, canon, exceptions).filter(isDrift);
}

/**
 * catalogRefs(repo) after the edits of planCatalogMoves that exceptions did not hold; the other references are
 * unchanged.
 */
export function refsAfterMoves(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): CatalogRef[] {
	const applied = resolve(planCatalogMoves(repo, canon, exceptions), exceptions)
		.findings.filter((d) => !isHeld(d))
		.map((d) => d.change);
	return catalogRefs(repo).map((ref) => {
		for (const c of applied) {
			if (c.kind !== 'json-set' || c.file !== ref.file) continue;
			if (c.path[0] === ref.section && c.path[1] === ref.name) {
				return { ...ref, catalog: catalogRef(c.value) as string };
			}
		}
		return ref;
	});
}
