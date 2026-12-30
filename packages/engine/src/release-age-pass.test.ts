import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import type { Canon } from './canon.ts';
import { check, checkRepo, syncRepo } from './check.ts';
import type { Exception } from './exceptions.ts';
import { WORKSPACE_FILE } from './repo.ts';
import { catalogRefsFiles, repoDir, testCanon, testRepo } from './testkit.ts';
import { renderedWorkspace } from './testkit-render.ts';
import { rulesOnly, TEST_SETTINGS } from './testkit-sources.ts';

const TEXT = `packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    '@test/stack': 1.10.0\n    '@test/other': 2.0.0\n`;

const canonOf = (...names: Parameters<typeof rulesOnly>): Canon =>
	testCanon({
		settings: { ...TEST_SETTINGS, rules: rulesOnly(...names) },
		catalogs: { dev: { '@test/stack': '1.10.0', '@test/other': '2.0.0' } },
	});

const canon = canonOf('release-age', 'release-age-exclude');

const rendered = (text: string, c: Canon = canon, exceptions: Exception[] = []): string =>
	renderedWorkspace(text, c, exceptions);

const found = (text: string, c: Canon = canon, exceptions: Exception[] = []) =>
	check(testRepo(c, { [WORKSPACE_FILE]: text }), c, exceptions);

const codes = (text: string, c: Canon = canon, exceptions: Exception[] = []) =>
	found(text, c, exceptions).map((f) => f.code);

test('one sync writes the key and the entries of the own packages, a second check is clean', () => {
	const dir = repoDir({ 'pnpm-workspace.yaml': TEXT, ...catalogRefsFiles(canon) });
	expect(syncRepo(dir, canon, []).applied.map((d) => d.target)).toStrictEqual([
		'pnpm-workspace.yaml:minimumReleaseAge',
		'minimumReleaseAgeExclude.@test/stack',
		'minimumReleaseAgeExclude.@test/other',
	]);
	expect(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')).toBe(
		`${TEXT}minimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
	expect(checkRepo(dir, canon, []).findings).toStrictEqual([]);
	expect(syncRepo(dir, canon, []).applied).toStrictEqual([]);
});

test('the list is already there: foreign entries and comments stay, the entry of the own package is brought up to date, the key is written', () => {
	const text = `${TEXT}minimumReleaseAgeExclude:\n  - foo@1.0.0 # why\n  # note\n  - '@test/stack@1.8.0 || 1.9.2'\n`;
	expect(rendered(text)).toBe(
		`${TEXT}minimumReleaseAgeExclude:\n  - foo@1.0.0 # why\n  # note\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\nminimumReleaseAge: 1440\n`,
	);
});

test('a key without a value: the same single pass, the comment stays', () => {
	const text = `${TEXT}minimumReleaseAge: # why\n`;
	expect(rendered(text)).toBe(
		`${TEXT}minimumReleaseAge: 1440 # why\nminimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
});

test.each([
	['an exception on the file', { file: 'pnpm-workspace.yaml', reason: 'r' }],
	[
		'the same with rule release-age',
		{ file: 'pnpm-workspace.yaml', rule: 'release-age', reason: 'r' },
	],
] satisfies [string, Exception][])('release-age is held (%s): the text is unchanged', (_n, e) => {
	expect(rendered(TEXT, canon, [e])).toBe(TEXT);
	const out = found(TEXT, canon, [e]);
	expect(out.map((f) => f.code)).toStrictEqual(['release-age']);
	expect(out[0]).toHaveProperty('suppressedBy', e);
});

test('an exception on the same file with rule file-drift does not hold the key', () => {
	const e: Exception = { file: 'pnpm-workspace.yaml', rule: 'file-drift', reason: 'r' };
	expect(rendered(TEXT, canon, [e])).toBe(
		`${TEXT}minimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
});

test("one package is held: the key and the other package's entry are written, the exception is not stale", () => {
	const e: Exception = { catalog: 'dev', name: '@test/stack', reason: 'r' };
	expect(rendered(TEXT, canon, [e])).toBe(
		`${TEXT}minimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - '@test/other@2.0.0'\n`,
	);
	expect(codes(TEXT, canon, [e])).not.toContain('stale-exception');
});

test.each(['0', 'abc'])('minimumReleaseAge: %s gives no entries, the text is unchanged', (v) => {
	const text = `${TEXT}minimumReleaseAge: ${v}\n`;
	expect(codes(text)).not.toContain('release-age-exclude');
	expect(rendered(text)).toBe(text);
});

test('minimumReleaseAge: 60 plans the entries, the key is unchanged', () => {
	const text = `${TEXT}minimumReleaseAge: 60\n`;
	expect(rendered(text)).toBe(
		`${text}minimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
});

test('release-age is off: without the key the plan is empty, with the key the entries are as before', () => {
	const off = canonOf('release-age-exclude');
	expect(rendered(TEXT, off)).toBe(TEXT);
	expect(codes(TEXT, off)).toStrictEqual([]);
	const keyed = `${TEXT}minimumReleaseAge: 1440\n`;
	expect(rendered(keyed, off)).toBe(
		`${keyed}minimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
});

test('release-age-exclude is off: only the key is written', () => {
	expect(rendered(TEXT, canonOf('release-age'))).toBe(`${TEXT}minimumReleaseAge: 1440\n`);
});

test('release-age is off: an anchor reference reads as a set age, the entries are planned', () => {
	const text = `${TEXT}age: &a 1440\nminimumReleaseAge: *a\n`;
	expect(rendered(text, canonOf('release-age-exclude'))).toBe(
		`${text}minimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
});

test('a canon with release-age: a conforming repository is clean', () => {
	const c = canonOf('release-age', 'release-age-exclude');
	expect(check(testRepo(c), c, [])).toStrictEqual([]);
});
