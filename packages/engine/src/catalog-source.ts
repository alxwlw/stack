import type { Canon } from './canon.ts';
import { pairFindings } from './catalog-moves.ts';
import { canonGroups, catalogRef, orList, overrideEntries, rootSpec } from './catalog-refs.ts';
import type { Exception } from './exceptions.ts';
import { type Finding, isDrift } from './findings.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';

// Whether the value of an `overrides` entry is fine for a canon package of the `own` groups: a reference to its group,
// the canon version or `workspace:…`.
function fits(value: string, name: string, own: readonly string[], canon: Canon): boolean {
	if (value.startsWith('workspace:')) return true;
	const catalog = catalogRef(value);
	if (catalog !== undefined) return own.includes(catalog);
	return own.some((group) => String(canon.catalogs[group]?.[name]) === value);
}

// An `overrides` entry whose key is a canon package name. Accepted: what fits accepts, and `$<the same name>`
// when the value from the root package.json passes fits itself (pnpm reads `$name` through it).
function overrideFinding(
	file: string,
	path: string,
	name: string,
	value: string,
	repo: Repo,
	canon: Canon,
	groups: ReadonlyMap<string, readonly string[]>,
): Finding | undefined {
	const own = groups.get(name);
	if (own === undefined || fits(value, name, own, canon)) return undefined;
	let via = '';
	if (value === `$${name}`) {
		const spec = rootSpec(repo, name);
		if (spec !== undefined) {
			if (fits(spec, name, own, canon)) return undefined;
			via = ` ("${spec}" in package.json)`;
		}
	}
	return {
		code: 'catalog-source',
		target: `${file}:${path}.${name}`,
		message: `overrides set ${name} to "${value}"${via} instead of ${orList(own.map((g) => `catalog:${g}`))}`,
		file,
	};
}

// The `overrides` entries. Keys that are not canon package names (`parent>package`, `package@version`) are not read:
// the group table has no record for them.
function checkOverrides(
	repo: Repo,
	canon: Canon,
	groups: ReadonlyMap<string, readonly string[]>,
): Finding[] {
	return overrideEntries(repo).flatMap(({ file, path, key, value }) => {
		const found = overrideFinding(file, path, key, value, repo, canon, groups);
		return found === undefined ? [] : [found];
	});
}

/**
 * Canon packages not taken from the canon catalog that are fixed by hand: pairs sync does not move (references in
 * package.json and entries of foreign catalogs), then `overrides`. The movable pairs come from planCatalogMoves.
 */
export function checkCatalogSource(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Finding[] {
	if (!repo.paths.has(WORKSPACE_FILE)) return [];
	return [
		...pairFindings(repo, canon, exceptions).filter((f) => !isDrift(f)),
		...checkOverrides(repo, canon, canonGroups(canon)),
	];
}
