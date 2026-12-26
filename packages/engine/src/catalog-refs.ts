// Reading the repository's catalogs: `catalog:<name>` references in the dependency sections of package.json and in
// `overrides`, the catalog entries of pnpm-workspace.yaml. They decide whether a canon catalog entry is needed
// (catalogs.ts), where a canon package is taken from (catalog-source.ts) and whether it moves to the canon catalog
// (catalog-moves.ts).
import { isAlias, isMap, isNode, isScalar, type YAMLMap } from 'yaml';

import type { Canon } from './canon.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';

/** package.json sections in which a `catalog:<name>` reference takes a catalog entry. */
export const DEP_SECTIONS = [
	'dependencies',
	'devDependencies',
	'peerDependencies',
	'optionalDependencies',
] as const;

export interface CatalogRef {
	catalog: string;
	name: string;
	file: string;
	/** A package.json section or `overrides` (pnpm-workspace.yaml or `pnpm.overrides` of the root package.json). */
	section: (typeof DEP_SECTIONS)[number] | 'overrides';
}

/**
 * Catalog name in a `catalog:<name>` reference (empty is `default`, spaces trimmed); undefined — not a catalog
 * reference.
 */
export function catalogRef(spec: string): string | undefined {
	if (!spec.startsWith('catalog:')) return undefined;
	return spec.slice('catalog:'.length).trim() || 'default';
}

/** Package name → the canon groups whose catalogs hold it, in canon.catalogs order. */
export function canonGroups(canon: Canon): ReadonlyMap<string, readonly string[]> {
	const groups = new Map<string, string[]>();
	for (const [group, entries] of Object.entries(canon.catalogs)) {
		for (const name of Object.keys(entries)) {
			const known = groups.get(name);
			if (known === undefined) groups.set(name, [group]);
			else known.push(group);
		}
	}
	return groups;
}

export const orList = (items: readonly string[]): string => items.map((s) => `"${s}"`).join(' or ');

// doc.getIn() returns unknown: a scalar (the usual case) or a yaml collection node,
// if the catalog entry is broken (not a scalar). String() on an object gives "[object Object]" —
// JSON.stringify honestly shows what is really there.
function displayValue(v: unknown): string {
	if (v == null) return String(v);
	if (typeof v === 'string') return v;
	if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return v.toString();
	return JSON.stringify(v);
}

// A map behind a YAML alias; a reference to a missing anchor and a non-map give undefined.
export function mapOf(node: unknown, repo: Repo): YAMLMap | undefined {
	const doc = repo.workspace;
	if (doc === undefined) return undefined;
	const at = isAlias(node) ? node.resolve(doc) : node;
	return isMap(at) ? at : undefined;
}

// Text of a node's value for a message; empty (null) is undefined, as for an entry without a value.
export function textOf(node: unknown, repo: Repo): string | undefined {
	const doc = repo.workspace;
	const at = isAlias(node) && doc !== undefined ? node.resolve(doc) : node;
	if (isScalar(at)) return at.value == null ? undefined : displayValue(at.value);
	if (!isNode(at) || doc === undefined) return undefined;
	try {
		const value: unknown = at.toJS(doc);
		return value == null ? undefined : displayValue(value);
	} catch {
		return undefined;
	}
}

/**
 * A catalog entry in pnpm-workspace.yaml, YAML aliases resolved: version undefined — there is no entry, file or parsed
 * file (an empty entry value is also "none"); shared — the catalog (or the whole `catalogs`) is a YAML alias, and it
 * cannot be written into: the map is elsewhere in the file.
 */
export function catalogEntry(
	repo: Repo,
	group: string,
	name: string,
): { version: string | undefined; shared: boolean } {
	const catalogs = repo.workspace?.get('catalogs', true);
	const catalog = mapOf(catalogs, repo)?.get(group, true);
	const version = textOf(mapOf(catalog, repo)?.get(name, true), repo);
	return { version, shared: isAlias(catalogs) || isAlias(catalog) };
}

/** An `overrides` entry: the key as written and the value text; entries without a value are not listed. */
interface OverrideEntry {
	file: string;
	path: 'overrides' | 'pnpm.overrides';
	key: string;
	value: string;
}

/** The `overrides` entries of pnpm-workspace.yaml, then `pnpm.overrides` of the root package.json. */
export function overrideEntries(repo: Repo): OverrideEntry[] {
	const out: OverrideEntry[] = [];
	const doc = repo.workspace;
	if (doc !== undefined && isMap(doc.contents)) {
		const node = mapOf(doc.get('overrides', true), repo);
		for (const pair of node?.items ?? []) {
			const value = textOf(pair.value, repo);
			if (!isScalar(pair.key) || value === undefined) continue;
			out.push({ file: WORKSPACE_FILE, path: 'overrides', key: String(pair.key.value), value });
		}
	}
	const pnpm: unknown = repo.packages.get('package.json')?.pnpm;
	const overrides: unknown =
		typeof pnpm === 'object' && pnpm !== null ? Reflect.get(pnpm, 'overrides') : undefined;
	if (typeof overrides === 'object' && overrides !== null) {
		for (const [key, value] of Object.entries(overrides)) {
			if (value == null) continue;
			out.push({ file: 'package.json', path: 'pnpm.overrides', key, value: displayValue(value) });
		}
	}
	return out;
}

/** Package version in the root package.json that pnpm substitutes for `$name`; undefined — not declared as a string. */
export function rootSpec(repo: Repo, name: string): string | undefined {
	const root = repo.packages.get('package.json');
	// pnpm order: optionalDependencies, dependencies, devDependencies.
	for (const deps of [root?.optionalDependencies, root?.dependencies, root?.devDependencies]) {
		const spec: unknown =
			typeof deps === 'object' && deps !== null ? Reflect.get(deps, name) : undefined;
		if (typeof spec === 'string') return spec;
	}
	return undefined;
}

// Name of the package whose version an `overrides` key changes: `parent>package`, `package@range`. The separator is a
// `>` not preceded by a space, `|` or `@` (there it is part of a range): this is how pnpm splits the key.
export function overrideName(key: string): string {
	const at = key.search(/[^ |@]>/);
	const target = at < 0 ? key : key.slice(at + 2);
	// From index 1: a leading `@` is the scope of the name, not a version.
	const version = target.indexOf('@', 1);
	return version < 0 ? target : target.slice(0, version);
}

/** References of all parsed package.json files in repo.packages order, then overrides. */
export function catalogRefs(repo: Repo): CatalogRef[] {
	const refs: CatalogRef[] = [];
	for (const [file, pkg] of repo.packages) {
		for (const section of DEP_SECTIONS) {
			for (const [name, spec] of Object.entries((pkg[section] ?? {}) as Record<string, unknown>)) {
				const catalog = typeof spec === 'string' ? catalogRef(spec) : undefined;
				if (catalog !== undefined) refs.push({ catalog, name, file, section });
			}
		}
	}
	for (const { file, key, value } of overrideEntries(repo)) {
		const catalog = catalogRef(value);
		if (catalog === undefined) continue;
		refs.push({ catalog, name: overrideName(key), file, section: 'overrides' });
	}
	return refs;
}

/** All package.json files parsed: only then is it known that a reference does not exist. */
export function refsKnown(repo: Repo): boolean {
	return !repo.unreadable.some((f) => /(^|\/)package\.json$/.test(f.target));
}
