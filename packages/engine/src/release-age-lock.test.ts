import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parseDocument } from 'yaml';

import type { Canon } from './canon.ts';
import { checkRepo, plan, syncRepo } from './check.ts';
import { LOCKFILE, WORKSPACE_FILE } from './repo.ts';
import { repoDir, testCanon, testRepo } from './testkit.ts';
import { rulesOnly, TEST_SETTINGS } from './testkit-sources.ts';

// pnpm checks the old lock against the age before it updates it: while the canon's previous release is less than a day old, an entry
// without its version makes `pnpm install` of the same pass fail.

const canonOf = (version: string): Canon =>
	testCanon({
		settings: { ...TEST_SETTINGS, rules: rulesOnly('release-age', 'release-age-exclude') },
		catalogs: { dev: { '@test/stack': version, '@test/other': '2.0.0' } },
	});
const canon = canonOf('1.10.0');

const ws = (extra: string): string =>
	`packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    '@test/stack': 1.10.0\n    '@test/other': 2.0.0\n${extra}`;
const AGE = 'minimumReleaseAge: 1440\n';
const EXCLUDE = 'minimumReleaseAgeExclude';

// The shape of a real pnpm 12 lock: the first document is pnpm itself, the second is the packages; in snapshots the version has the peers appended.
const lock = (...keys: string[]): string =>
	[
		"---\nlockfileVersion: '9.0'\n\npackages:\n\n  'pnpm@12.0.0':\n    hasBin: true\n",
		"---\nlockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    devDependencies:\n      '@test/stack':\n        specifier: catalog:dev\n        version: 7.7.7\n",
		'packages:\n',
		...keys.map((k) => `  ${k}:\n    resolution: {integrity: sha512-x}\n`),
		'snapshots:\n',
		...keys.map((k) => `  ${k.replace(/'$/, "(peer@8.8.8)'")}: {}\n`),
	].join('\n');

const entries = (text: string, locked: string | undefined, c: Canon = canon): string[] =>
	plan(
		testRepo(c, {
			[WORKSPACE_FILE]: text,
			...(locked === undefined ? {} : { [LOCKFILE]: locked }),
		}),
		c,
	).flatMap((d) =>
		d.code === 'release-age-exclude' && d.change !== undefined && 'value' in d.change
			? [String(d.change.value)]
			: [],
	);

test('the version from the lock stays in the entry next to the new one', () => {
	const text = ws(`${AGE}${EXCLUDE}:\n  - '@test/stack@1.9.0'\n  - '@test/other@2.0.0'\n`);
	expect(entries(text, lock("'@test/stack@1.9.0'"))).toStrictEqual(['@test/stack@1.9.0 || 1.10.0']);
});

test('there was no entry: the new one carries the version from the lock too', () => {
	expect(entries(ws(''), lock("'@test/other@1.0.0'", "'@test/stack@1.9.0'"))).toStrictEqual([
		'@test/stack@1.9.0 || 1.10.0',
		'@test/other@1.0.0 || 2.0.0',
	]);
});

test('versions of the previous entry that the lock does not hold are dropped', () => {
	const text = ws(`${AGE}${EXCLUDE}:\n  - '@test/stack@1.7.0 || 1.8.0 || 1.9.0'\n`);
	expect(entries(text, lock("'@test/stack@1.9.0'"))[0]).toBe('@test/stack@1.9.0 || 1.10.0');
});

test('two versions of the package in the lock: both are in the entry, each once', () => {
	expect(entries(ws(AGE), lock("'@test/stack@1.6.0'", "'@test/stack@1.9.0'"))[0]).toBe(
		'@test/stack@1.6.0 || 1.9.0 || 1.10.0',
	);
});

test("the lock already holds the canon's version: it stands once", () => {
	expect(entries(ws(AGE), lock("'@test/stack@1.10.0'"))[0]).toBe('@test/stack@1.10.0');
});

test.each([
	['there is no lock', undefined],
	['the lock is empty', ''],
	[
		'the lock holds another package with the same start of the name',
		lock("'@test/stack-extra@1.9.0'"),
	],
	['the package in the lock is not from a registry', lock("'@test/stack@file:../stack'")],
])("%s: the entry has only the canon's version", (_name, locked) => {
	expect(entries(ws(AGE), locked)[0]).toBe('@test/stack@1.10.0');
});

test('a name without a scope stands unquoted in the lock, a dot in the name is not "any character"', () => {
	const c = testCanon({
		settings: {
			...TEST_SETTINGS,
			ownPackages: ['acme.kit'],
			rules: rulesOnly('release-age', 'release-age-exclude'),
		},
		catalogs: { dev: { 'acme.kit': '2.0.0' } },
	});
	const text = `packages: []\ncatalogs:\n  dev:\n    acme.kit: 2.0.0\n${AGE}`;
	expect(entries(text, lock('acme.kit@1.0.0', 'acmeXkit@1.5.0'), c)).toStrictEqual([
		'acme.kit@1.0.0 || 2.0.0',
	]);
});

test('sync on disk: a repeat is empty, the next release again leaves two versions', () => {
	const dir = repoDir({
		[WORKSPACE_FILE]: ws(`${AGE}${EXCLUDE}:\n  - '@test/stack@1.9.0'\n  - '@test/other@2.0.0'\n`),
		[LOCKFILE]: lock("'@test/stack@1.9.0'"),
	});
	const own = (): unknown =>
		parseDocument(readFileSync(join(dir, WORKSPACE_FILE), 'utf8')).toJS()[EXCLUDE][0];
	syncRepo(dir, canon, []);
	expect(own()).toBe('@test/stack@1.9.0 || 1.10.0');
	expect(checkRepo(dir, canon, []).findings).toStrictEqual([]);
	expect(syncRepo(dir, canon, []).applied).toStrictEqual([]);

	const next = repoDir({
		[WORKSPACE_FILE]: readFileSync(join(dir, WORKSPACE_FILE), 'utf8'),
		[LOCKFILE]: lock("'@test/stack@1.10.0'"),
	});
	syncRepo(next, canonOf('1.11.0'), []);
	expect(parseDocument(readFileSync(join(next, WORKSPACE_FILE), 'utf8')).toJS()[EXCLUDE][0]).toBe(
		'@test/stack@1.10.0 || 1.11.0',
	);
});
