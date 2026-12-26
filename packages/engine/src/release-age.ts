import { type Document, isAlias, isMap, isScalar, isSeq } from 'yaml';

import type { Canon } from './canon.ts';
import { type Exception, isHeld, resolve } from './exceptions.ts';
import type { Drift, Finding } from './findings.ts';
import { LOCKFILE, type Repo, WORKSPACE_FILE } from './repo.ts';

const KEY = 'minimumReleaseAgeExclude';
const AGE_KEY = 'minimumReleaseAge';

// Whether an exclude line covers a package version: a bare name, `<pattern>*` (only for a canon pattern ending in
// `/`: a prefix the name starts with) or `<name>@<list joined by ||>`.
function covers(
	entry: string,
	name: string,
	version: string,
	patterns: readonly string[],
): boolean {
	const e = entry.trim();
	if (e === name) return true;
	if (patterns.some((p) => p.endsWith('/') && e === `${p}*` && name.startsWith(p))) return true;
	if (!e.startsWith(`${name}@`)) return false;
	return e
		.slice(name.length + 1)
		.split('||')
		.some((v) => v.trim() === version);
}

// The package key in pnpm-lock.yaml: `  '@scope/name@1.2.3':` or `  name@1.2.3:`; in snapshots the version is followed
// by peers in parentheses. A version not from the registry (file:, https:) does not start with a digit.
const LOCK_KEY = /^ {2}'?(@?[^@'\s]+)@(\d[^'():\s]*)/gm;

// The versions of the package now in the lock, each once and in lock order; no lock means empty.
function lockedVersions(repo: Repo, name: string): string[] {
	const keys = (repo.files.get(LOCKFILE) ?? '').matchAll(LOCK_KEY);
	return [...new Set([...keys].filter((m) => m[1] === name).map((m) => m[2] as string))];
}

// While minimumReleaseAge is on in pnpm-workspace.yaml, pnpm install rejects a fresh own package of the canon (dev
// catalog and dependencies of the canon package) on the day of publication: sync keeps the canon's versions in
// minimumReleaseAgeExclude. Other entries and their order are left alone. An own entry that does not cover the version
// is set to the versions of the lock and the current one (the list does not grow from release to release: earlier
// versions no longer in the lock drop out); an entry that already covers the version is left alone; no entry — a new
// one at the end. The lock versions are needed because pnpm checks the age of the old lock before updating it: without
// them a release out less than a day after the previous one fails `pnpm install` right after sync.
// The entries are also needed when the key is not there yet but this same `sync` run will write it (the release-age
// rule is on in the canon and no repository exception held its finding): without the entries `pnpm install` of the
// same run would reject the canon's fresh packages. Whether it will write is decided by resolve over the
// planReleaseAge plan; the exception fields are not compared here.
// The rule names an intention: the position of a new entry and the creation of the list (no key, a key without a
// value) are decided by the applier, so findings do not depend on each other and any of them can be held.
export function planReleaseAgeExcludes(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Drift[] {
	const doc = repo.workspace;
	if (doc === undefined) return [];
	const age = releaseAge(doc);
	if (!(age !== undefined && age > 0) && !writesAgeKey(repo, canon, exceptions)) return [];
	const existing = doc.get(KEY);
	// Not a sequence (scalar, map): its structure is left alone.
	if (existing != null && !isSeq(existing)) return [];
	const items: (string | undefined)[] = (existing?.items ?? []).map((n) =>
		isScalar(n) && typeof n.value === 'string' ? n.value : undefined,
	);
	const plan: Drift[] = [];
	for (const { name, version } of canon.ownPackages) {
		if (items.some((s) => s !== undefined && covers(s, name, version, canon.settings.ownPackages)))
			continue;
		// Existing items do not move, new ones go to the end: the index of an own entry is correct under any
		// subset of applied edits.
		const own = items.findIndex((s) => s !== undefined && s.trim().startsWith(`${name}@`));
		const locked = lockedVersions(repo, name).filter((v) => v !== version);
		const entry = `${name}@${[...locked, version].join(' || ')}`;
		plan.push({
			code: 'release-age-exclude',
			target: `${KEY}.${name}`,
			message: `${KEY} does not cover ${name}@${version}`,
			name,
			fix: `${KEY}: ${entry}`,
			change:
				own >= 0
					? {
							kind: 'yaml-set',
							file: WORKSPACE_FILE,
							path: [KEY, own],
							value: entry,
						}
					: { kind: 'yaml-append', file: WORKSPACE_FILE, path: [KEY], value: entry },
		});
	}
	return plan;
}

// Whether this run will write the key: the rule is on and the plan has a finding the exceptions did not hold.
function writesAgeKey(repo: Repo, canon: Canon, exceptions: readonly Exception[]): boolean {
	const params = canon.settings.rules['release-age'];
	if (params === undefined) return false;
	return resolve(planReleaseAge(repo, params.minutes), exceptions).findings.some((d) => !isHeld(d));
}

/**
 * Minutes of minimumReleaseAge: undefined — not set (no key, empty value, `~`); NaN — not a whole number of minutes.
 * An anchor reference is resolved; pnpm reads an unsigned integer, quoted and hexadecimal included;
 * yaml does not tell `60.0` and `1e3` from an integer, but pnpm 12 rejects them.
 */
export function releaseAge(doc: Document): number | undefined {
	let node = doc.get(AGE_KEY, true);
	if (isAlias(node)) node = node.resolve(doc);
	if (node == null) return undefined;
	if (!isScalar(node)) return Number.NaN;
	const { value } = node;
	if (value === null || value === undefined) return undefined;
	const n =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim() !== ''
				? Number(value)
				: Number.NaN;
	return Number.isSafeInteger(n) && n >= 0 ? n : Number.NaN;
}

const ageTarget = `${WORKSPACE_FILE}:${AGE_KEY}`;

// The rule is silent without pnpm-workspace.yaml and on a document whose top is not a map (an empty one is fine):
// setIn throws on such a node.
function topIsMap(doc: Document): boolean {
	return doc.contents == null || isMap(doc.contents);
}

// No key (or it is empty) — one edit: the number is put in place, the file's comments stay. A smaller or non-numeric
// value gets no edit: a human decides.
export function planReleaseAge(repo: Repo, minutes: number): Drift[] {
	const doc = repo.workspace;
	if (doc === undefined || !topIsMap(doc) || releaseAge(doc) !== undefined) return [];
	return [
		{
			code: 'release-age',
			target: ageTarget,
			file: WORKSPACE_FILE,
			message: `${AGE_KEY} is not set, the canon requires at least ${minutes} minutes`,
			fix: `${WORKSPACE_FILE} ${AGE_KEY}: — → ${minutes}`,
			change: { file: WORKSPACE_FILE, kind: 'yaml-set', path: [AGE_KEY], value: minutes },
		},
	];
}

export function checkReleaseAge(repo: Repo, minutes: number): Finding[] {
	const doc = repo.workspace;
	if (doc === undefined || !topIsMap(doc)) return [];
	const age = releaseAge(doc);
	if (age === undefined || age >= minutes) return [];
	const message = Number.isNaN(age)
		? `${AGE_KEY} is not a whole number of minutes, the canon requires at least ${minutes}: set it by hand`
		: `${AGE_KEY} is ${age}, below the canon's ${minutes} minutes: raise it by hand`;
	return [{ code: 'release-age', target: ageTarget, file: WORKSPACE_FILE, message }];
}
