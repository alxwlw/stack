import type { Canon } from './canon.ts';
import { refsAfterMoves } from './catalog-moves.ts';
import { catalogEntry, type CatalogRef, catalogRefs, refsKnown } from './catalog-refs.ts';
import type { Exception } from './exceptions.ts';
import { type Drift, type Finding, isDrift } from './findings.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';
import { deletable } from './yaml-delete.ts';

// The references that make canon entries needed — as they will be after this same sync: with the catalog-source rule
// enabled, with pairs moved; disabled, as written. One set per run for check, sync and the image tag.
function refsAfterSync(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): readonly CatalogRef[] {
	const moved = canon.settings.rules['catalog-source'] !== undefined;
	return moved ? refsAfterMoves(repo, canon, exceptions) : catalogRefs(repo);
}

// Whether an entry is needed — is it referenced; undefined — no reference found, but not every package.json parsed.
function isNeeded(
	repo: Repo,
	refs: readonly CatalogRef[],
	catalog: string,
	name: string,
): boolean | undefined {
	if (refs.some((ref) => ref.catalog === catalog && ref.name === name)) return true;
	return refsKnown(repo) ? false : undefined;
}

/** What is known about a catalog entry; undefined — unknown: a file needed for the answer exists but did not parse. */
export interface CatalogState {
	present: boolean | undefined;
	needed: boolean | undefined;
}

export function catalogState(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
	{ catalog, name }: { catalog: string; name: string },
): CatalogState {
	const needed = isNeeded(repo, refsAfterSync(repo, canon, exceptions), catalog, name);
	// The file is there but did not parse: neither the entry nor the references of its `overrides` were read.
	if (repo.workspace === undefined && repo.paths.has(WORKSPACE_FILE)) {
		return { present: undefined, needed: needed || undefined };
	}
	return { present: catalogEntry(repo, catalog, name).version !== undefined, needed };
}

// One pass and one predicate for check and sync — see planFiles. A canon entry is needed while a `catalog:<group>`
// reference to it exists: a needed one is brought to the canon version (under a YAML alias — a finding without an
// edit), an unneeded one is deleted if deleteEntry can do that.
function catalogFindings(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): (Finding | Drift)[] {
	// No document: there is no file or it did not parse (the finding is in repo.unreadable).
	const doc = repo.workspace;
	if (doc === undefined) return [];
	const text = repo.files.get(WORKSPACE_FILE) as string;
	const refs = refsAfterSync(repo, canon, exceptions);
	const out: (Finding | Drift)[] = [];
	for (const [group, entries] of Object.entries(canon.catalogs)) {
		for (const [name, version] of Object.entries(entries)) {
			// YAML parses `typescript: 7` and `26.1` as numbers — compare as strings.
			const { version: from, shared } = catalogEntry(repo, group, name);
			const needed = isNeeded(repo, refs, group, name);
			const path = ['catalogs', group, name];
			const item = { target: path.join('.'), catalog: group, name };
			if (needed === true && from !== version) {
				const finding: Finding = {
					...item,
					code: from === undefined ? 'catalog-missing' : 'catalog-drift',
					message:
						from === undefined
							? `catalog entry missing: expected ${version}`
							: `${from} instead of ${version}`,
				};
				const fix = `catalog ${group}.${name}: ${from ?? '—'} → ${version}`;
				const change = { kind: 'yaml-set', file: WORKSPACE_FILE, path, value: version } as const;
				out.push(shared ? finding : { ...finding, fix, change });
			}
			if (needed === false && deletable(doc, text, path)) {
				out.push({
					...item,
					code: 'catalog-unused',
					message: `nothing takes ${name} from "catalog:${group}"`,
					fix: `catalog ${group}.${name}: ${from} → —`,
					change: { kind: 'yaml-delete', file: WORKSPACE_FILE, path },
				});
			}
		}
	}
	return out;
}

/** Catalog drift that sync closes. */
export function planCatalogs(repo: Repo, canon: Canon, exceptions: readonly Exception[]): Drift[] {
	return catalogFindings(repo, canon, exceptions).filter(isDrift);
}

/** The rest: a needed catalog entry under a YAML alias — it is fixed by hand. */
export function checkCatalogs(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Finding[] {
	return catalogFindings(repo, canon, exceptions).filter((f) => !isDrift(f));
}
