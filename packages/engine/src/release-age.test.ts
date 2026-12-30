import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { isSeq, parseDocument } from 'yaml';

import { type Canon, canonFor } from './canon.ts';
import { check, plan, syncRepo } from './check.ts';
import type { Exception } from './exceptions.ts';
import type { Change } from './findings.ts';
import { WORKSPACE_FILE } from './repo.ts';
import { catalogRefsFiles, repoDir, testCanon, testRepo } from './testkit.ts';
import { renderedWorkspace } from './testkit-render.ts';
import { ACME_SETTINGS, rulesWithout, TEST_SETTINGS, testSource } from './testkit-sources.ts';

const KEY = 'minimumReleaseAgeExclude';

const canon = testCanon({ catalogs: { dev: { '@test/stack': '1.10.0', oxlint: '1.90.0' } } });

const ws = (extra: string) =>
	`packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    '@test/stack': 1.10.0\n    oxlint: 1.90.0\n${extra}`;
const AGE = 'minimumReleaseAge: 1440\n';

const drift = (text: string, c: Canon = canon) =>
	plan(testRepo(c, { 'pnpm-workspace.yaml': text }), c).filter(
		(f) => f.code === 'release-age-exclude',
	);

const rendered = (text: string, c: Canon = canon, exceptions: Exception[] = []): string =>
	renderedWorkspace(text, c, exceptions);
const list = (out: string): unknown => parseDocument(out).toJS().minimumReleaseAgeExclude;

test('without minimumReleaseAge and without the release-age rule there are no findings', () => {
	const off = testCanon({
		settings: { ...TEST_SETTINGS, rules: rulesWithout('release-age') },
		catalogs: canon.catalogs,
	});
	expect(drift(ws(''), off)).toEqual([]);
});

test('minimumReleaseAge: 0 gives no findings', () => {
	expect(drift(ws('minimumReleaseAge: 0\n'))).toEqual([]);
});

test('without an entry sync adds @test/stack@1.10.0', () => {
	const out = rendered(ws(`${AGE}minimumReleaseAgeExclude:\n  - foo@1.0.0\n`));
	expect(list(out)).toEqual(['foo@1.0.0', '@test/stack@1.10.0']);
	expect(out).not.toContain('oxlint@');
});

test('an entry of an own package with other versions is replaced by one current entry', () => {
	const out = rendered(ws(`${AGE}minimumReleaseAgeExclude:\n  - '@test/stack@1.8.0 || 1.9.2'\n`));
	expect(list(out)).toEqual(['@test/stack@1.10.0']);
});

test.each(['@test/stack@1.9.2 || 1.10.0', '@test/stack', '@test/*', '@test/stack@1.10.0'])(
	'the version is already covered: no findings, sync writes nothing (%s)',
	(entry) => {
		const text = ws(`${AGE}minimumReleaseAgeExclude:\n  - '${entry}'\n`);
		expect(drift(text)).toEqual([]);
		expect(rendered(text)).toBe(text);
	},
);

test('foreign entries, their order and comments are left alone', () => {
	const out = rendered(
		ws(`${AGE}# kept for a reason — é\n${KEY}:\n  - foo@1.0.0 # temporary — ü\n  - bar\n`),
	);
	expect(list(out)).toEqual(['foo@1.0.0', 'bar', '@test/stack@1.10.0']);
	expect(out).toContain('# kept for a reason — é');
	expect(out).toContain('# temporary — ü');
});

// The text of the file differs only in the entry of the own package: neighbours, order, quotes, comments
// (the one on the entry's own line too) and everything after the list stay.
const around = (own: string): string =>
	ws(
		`${AGE}# kept for a reason — é\n${KEY}:\n  - foo@1.0.0 # temporary — ü\n  # - '@test/other@0.1.0'\n` +
			`  - ${own} # own — ß\n  - "bar"\n\n# tail — é\nlinkWorkspacePackages: true\n`,
	);

test.each([
	["'@test/stack@1.8.0 || 1.9.2'", "'@test/stack@1.10.0'"],
	['"@test/stack@1.8.0 || 1.9.2"', '"@test/stack@1.10.0"'],
])('the text of the file differs only in the entry of the own package (%s)', (before, after) => {
	expect(rendered(around(before))).toBe(around(after));
});

const ELEVEN = Array.from({ length: 11 }, (_, i) => `1.8.${i}`).join(' || ');
test.each([
	['one old version', '@test/stack@1.9.2'],
	['eleven versions without the current one', `@test/stack@${ELEVEN}`],
	['a range', '@test/stack@^1.0.0'],
	['a version pattern', '@test/stack@1.x'],
	['nothing after @', '@test/stack@'],
])(
	'an entry of an own package that does not cover the version (%s) becomes one current entry',
	(_name, entry) => {
		const text = ws(`${AGE}${KEY}:\n  - '${entry}'\n`);
		expect(drift(text)).toHaveLength(1);
		expect(list(rendered(text))).toStrictEqual(['@test/stack@1.10.0']);
	},
);

test('a commented-out entry is not an entry: the comment stays, the new one goes to the end', () => {
	const out = rendered(ws(`${AGE}${KEY}:\n  - foo\n  # - '@test/stack@1.6.0'\n`));
	expect(list(out)).toStrictEqual(['foo', '@test/stack@1.10.0']);
	expect(out).toContain("# - '@test/stack@1.6.0'");
});

test('an entry of an own package held by an exception does not change', () => {
	const text = ws(`${AGE}${KEY}:\n  - '@test/stack@1.8.0 || 1.9.2'\n`);
	const held = [{ catalog: 'dev', name: '@test/stack', reason: 'held' }];
	expect(rendered(text, canon, held)).toBe(text);
});

test('two own entries without the current version: the first is rewritten, the second is left alone', () => {
	const out = rendered(ws(`${AGE}${KEY}:\n  - '@test/stack@1.0.0'\n  - '@test/stack@1.1.0'\n`));
	expect(list(out)).toStrictEqual(['@test/stack@1.10.0', '@test/stack@1.1.0']);
});

test('a second sync is empty, and the next canon version again leaves one entry', () => {
	const once = rendered(ws(`${AGE}${KEY}:\n  - '@test/stack@1.8.0 || 1.9.2'\n`));
	expect(drift(once)).toStrictEqual([]);
	const next = testCanon({ catalogs: { dev: { '@test/stack': '1.11.0', oxlint: '1.90.0' } } });
	expect(list(rendered(once, next))).toStrictEqual(['@test/stack@1.11.0']);
});

test('without the key a sequence is created, not a map', () => {
	const out = rendered(ws(AGE));
	const node = parseDocument(out).get('minimumReleaseAgeExclude');
	expect(isSeq(node)).toBe(true);
	expect(list(out)).toEqual(['@test/stack@1.10.0']);
});

test('the exception { catalog: dev, name: @test/stack } holds the finding', () => {
	const text = ws(AGE);
	const exception = { catalog: 'dev', name: '@test/stack', reason: 'held' };
	const found = check(testRepo(canon, { 'pnpm-workspace.yaml': text }), canon, [exception]);
	expect(
		found.filter((f) => f.code === 'release-age-exclude').map((f) => f.suppressedBy?.reason),
	).toEqual(['held']);
	expect(rendered(text, canon, [exception])).toBe(text);
});

test('check shows release-age-exclude as fixable by sync', () => {
	const found = check(testRepo(canon, { 'pnpm-workspace.yaml': ws(AGE) }), canon, []);
	const f = found.filter((x) => x.code === 'release-age-exclude');
	expect(f).toHaveLength(1);
	expect(f[0]).toHaveProperty('change');
	expect(f[0]?.target).toBe('minimumReleaseAgeExclude.@test/stack');
});

test('a list without spaces is recognised', () => {
	const covered = ws(`${AGE}minimumReleaseAgeExclude:\n  - '@test/stack@1.8.0||1.10.0'\n`);
	expect(drift(covered)).toEqual([]);
	const out = rendered(ws(`${AGE}minimumReleaseAgeExclude:\n  - '@test/stack@1.8.0||1.9.2'\n`));
	expect(list(out)).toEqual(['@test/stack@1.10.0']);
});

test('catalogs and release-age in one sync', () => {
	const text = `# header — é\npackages:\n  - packages/*\n\n${AGE}\ncatalogs:\n  dev:\n    '@test/stack': 1.9.0 # old — ü\n`;
	const repo = repoDir({ 'pnpm-workspace.yaml': text, ...catalogRefsFiles(canon) });
	const { applied } = syncRepo(repo, canon, []);
	expect(applied.map((d) => d.code).sort()).toEqual([
		'catalog-drift',
		'catalog-missing',
		'release-age-exclude',
	]);
	const out = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8');
	expect(out).toContain('# header — é');
	expect(out).toContain('# old — ü');
	const js = parseDocument(out).toJS();
	expect(js.catalogs.dev['@test/stack']).toBe('1.10.0');
	expect(js.minimumReleaseAgeExclude).toEqual(['@test/stack@1.10.0']);
});

const canon2 = testCanon({
	catalogs: { dev: { '@test/stack': '1.10.0', '@test/other': '2.0.0', oxlint: '1.90.0' } },
});
const ws2 = (extra: string) =>
	`packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    '@test/stack': 1.10.0\n    '@test/other': 2.0.0\n    oxlint: 1.90.0\n${extra}`;

test('several packages: the existing entry is replaced in place, the new one goes to the end', () => {
	const out = rendered(
		ws2(`${AGE}minimumReleaseAgeExclude:\n  - foo\n  - '@test/stack@1.0.0'\n`),
		canon2,
	);
	expect(list(out)).toEqual(['foo', '@test/stack@1.10.0', '@test/other@2.0.0']);
});

test('several packages without the key give both entries', () => {
	const out = rendered(ws2(AGE), canon2);
	expect(list(out)).toEqual(['@test/stack@1.10.0', '@test/other@2.0.0']);
});

test('the key is there but has no value: a sequence is created, sync does not fail', () => {
	const out = rendered(ws(`${AGE}minimumReleaseAgeExclude:\n`));
	expect(list(out)).toEqual(['@test/stack@1.10.0']);
	expect(list(rendered(ws2(`${AGE}minimumReleaseAgeExclude:\n`), canon2))).toEqual([
		'@test/stack@1.10.0',
		'@test/other@2.0.0',
	]);
});

test.each(['foo', '{ a: b }'])(
	'minimumReleaseAgeExclude is not a sequence (%s): no findings, the text is unchanged',
	(value) => {
		const text = ws(`${AGE}minimumReleaseAgeExclude: ${value}\n`);
		expect(drift(text)).toEqual([]);
		expect(rendered(text)).toBe(text);
	},
);

const OWN = {
	'@test/stack': '@test/stack@1.10.0',
	'@test/other': '@test/other@2.0.0',
	'@test/third': '@test/third@3.0.0',
} as const;
type Name = keyof typeof OWN;
const NAMES = Object.keys(OWN) as Name[];
const canon3 = testCanon({
	catalogs: {
		dev: {
			'@test/stack': '1.10.0',
			'@test/other': '2.0.0',
			'@test/third': '3.0.0',
			oxlint: '1.90.0',
		},
	},
});
const ws3 = (extra: string) =>
	`packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    '@test/stack': 1.10.0\n    '@test/other': 2.0.0\n    '@test/third': 3.0.0\n    oxlint: 1.90.0\n${AGE}${extra}`;
const hold = (...names: string[]): Exception[] =>
	names.map((name) => ({ catalog: 'dev', name, reason: 'held' }));
const changes = (text: string): Change[] =>
	plan(testRepo(canon3, { [WORKSPACE_FILE]: text }), canon3)
		.filter((f) => f.code === 'release-age-exclude')
		.map((d) => d.change);

// The state of the key: its title, the tail of the file, the foreign entries of the list.
const STATES: [string, string, string[]][] = [
	['no key', '', []],
	['a key without a value', `${KEY}:\n`, []],
	['an empty list', `${KEY}: []\n`, []],
	['a foreign entry', `${KEY}:\n  - foo@1.0.0\n`, ['foo@1.0.0']],
];
const OWN_ENTRY = `${KEY}:\n  - foo\n  - '@test/stack@1.0.0'\n`;

test.each(STATES)(
	'the plan does not depend on the state of the key (%s): yaml-append per package, without indices',
	(_, extra) => {
		expect(changes(ws3(extra))).toEqual(
			NAMES.map((name) => ({
				kind: 'yaml-append',
				file: WORKSPACE_FILE,
				path: [KEY],
				value: OWN[name],
			})),
		);
	},
);

test('an entry of an own package with another version gives yaml-set at its index, the other packages give yaml-append', () => {
	expect(changes(ws3(OWN_ENTRY))).toEqual([
		{
			kind: 'yaml-set',
			file: WORKSPACE_FILE,
			path: [KEY, 1],
			value: '@test/stack@1.10.0',
		},
		{ kind: 'yaml-append', file: WORKSPACE_FILE, path: [KEY], value: OWN['@test/other'] },
		{ kind: 'yaml-append', file: WORKSPACE_FILE, path: [KEY], value: OWN['@test/third'] },
	]);
});

test.each<[string, string, string[]]>([
	['no key', '', ['@test/other@2.0.0', '@test/third@3.0.0']],
	['a key without a value', `${KEY}:\n`, ['@test/other@2.0.0', '@test/third@3.0.0']],
	[
		'a foreign entry',
		`${KEY}:\n  - foo@1.0.0\n`,
		['foo@1.0.0', '@test/other@2.0.0', '@test/third@3.0.0'],
	],
])('@test/stack is held (%s): the list has no null, sync does not fail', (_, extra, expected) => {
	expect(list(rendered(ws3(extra), canon3, hold('@test/stack')))).toEqual(expected);
});

// Every subset of held packages except "all are held": 7 subsets for each of the 4 states of the key.
const SUBSETS = Array.from({ length: 2 ** NAMES.length - 1 }, (_, mask) =>
	NAMES.filter((_, i) => (mask & (1 << i)) !== 0),
);
test.each(
	STATES.flatMap(([state, extra, foreign]) =>
		SUBSETS.map((held): [string, string, string, string[], Name[]] => [
			state,
			held.join(', ') || 'nothing',
			extra,
			foreign,
			held,
		]),
	),
)(
	"%s, held: %s — the applied entries stand in a row in the canon's order",
	(_s, _h, extra, foreign, held) => {
		const out = rendered(ws3(extra), canon3, hold(...held));
		expect(list(out)).toEqual([
			...foreign,
			...NAMES.filter((name) => !held.includes(name)).map((name) => OWN[name]),
		]);
	},
);

test.each(STATES)('all entries are held (%s): the text is unchanged', (_, extra) => {
	const text = ws3(extra);
	expect(rendered(text, canon3, hold(...NAMES))).toBe(text);
});

test.each<[Name, string[]]>([
	['@test/stack', ['foo', '@test/stack@1.0.0', OWN['@test/other'], OWN['@test/third']]],
	['@test/other', ['foo', '@test/stack@1.10.0', OWN['@test/third']]],
	['@test/third', ['foo', '@test/stack@1.10.0', OWN['@test/other']]],
])('replacement of the existing entry and additions, held: %s', (name, expected) => {
	expect(list(rendered(ws3(OWN_ENTRY), canon3, hold(name)))).toEqual(expected);
});

test('non-string list items are not own entries, the entry goes to the end', () => {
	const out = rendered(ws(`${AGE}${KEY}:\n  - 5\n  - { a: b }\n`));
	expect(list(out)).toEqual([5, { a: 'b' }, '@test/stack@1.10.0']);
});

test('minimumReleaseAgeExclude is an alias of a sequence: no findings, the text is unchanged', () => {
	const text = ws(`${AGE}shared: &shared\n  - a\n${KEY}: *shared\n`);
	expect(drift(text)).toEqual([]);
	expect(rendered(text)).toBe(text);
});

test('a key without a value and with a comment keeps the comment', () => {
	const out = rendered(ws(`${AGE}${KEY}: # kept — é\n`));
	expect(list(out)).toEqual(['@test/stack@1.10.0']);
	expect(out).toContain('# kept — é');
});

const transitive = testCanon({
	catalogs: { dev: { '@test/stack': '1.2.3' } },
	ownPackages: [
		{ name: '@test/stack', version: '1.2.3' },
		{ name: '@test/repo-rules', version: '1.2.3' },
	],
});

const wsTransitive = (extra: string) =>
	`packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    '@test/stack': 1.2.3\n${extra}`;

test('an own package outside the dev catalog gets an entry', () => {
	const found = drift(wsTransitive(AGE), transitive);
	expect(found.map((f) => f.target)).toStrictEqual([
		'minimumReleaseAgeExclude.@test/stack',
		'minimumReleaseAgeExclude.@test/repo-rules',
	]);
	expect(found[1]?.change).toStrictEqual({
		kind: 'yaml-append',
		file: 'pnpm-workspace.yaml',
		path: ['minimumReleaseAgeExclude'],
		value: '@test/repo-rules@1.2.3',
	});
});

test.each(['@test/*', '@test/repo-rules'])(
	'the entry %s covers an own package outside the catalog',
	(entry) => {
		const text = wsTransitive(`${AGE}${KEY}:\n  - '@test/stack@1.2.3'\n  - '${entry}'\n`);
		expect(drift(text, transitive)).toStrictEqual([]);
	},
);

test("an exact dependency of the canon gets an entry at its own version, not at the canon's version", () => {
	const source = testSource({
		manifest: { name: '@test/stack', version: '1.2.3', dependencies: { '@test/engine': '1.0.7' } },
	});
	const exact = canonFor(source, { profile: 'app', with: [], exceptions: [] });
	expect(list(rendered(`packages:\n  - packages/*\n${AGE}`, exact))).toStrictEqual([
		'@test/engine@1.0.7',
	]);
});

test('a catalog+name exception holds the finding for a package outside the catalog', () => {
	const text = wsTransitive(AGE);
	const exception = { catalog: 'dev', name: '@test/repo-rules', reason: 'held' };
	const found = check(testRepo(transitive, { 'pnpm-workspace.yaml': text }), transitive, [
		exception,
	]);
	const mine = found.filter((f) => f.code === 'release-age-exclude');
	expect(mine.find((f) => f.target.endsWith('@test/repo-rules'))?.suppressedBy?.reason).toBe(
		'held',
	);
	expect(found.some((f) => f.code === 'stale-exception')).toBe(false);
	expect(rendered(text, transitive, [exception])).not.toContain('@test/repo-rules');
});

test('an entry <scope>/* covers the packages of its scope and does not cover a package named by an exact name', () => {
	const acme = testCanon({
		settings: ACME_SETTINGS,
		catalogs: { dev: { '@acme/lint': '1.0.0', 'acme-engine': '2.0.0' } },
	});
	const text = `packages:\n  - packages/*\n\n${AGE}${KEY}:\n  - '@acme/*'\n  - '@test/*'\n`;
	expect(drift(text, acme).map((d) => d.fix)).toStrictEqual([
		'minimumReleaseAgeExclude: acme-engine@2.0.0',
	]);
});

test('an entry <name>* does not cover a package whose pattern is an exact name', () => {
	const acme = testCanon({
		settings: ACME_SETTINGS,
		catalogs: { dev: { '@acme/lint': '1.0.0', 'acme-engine': '2.0.0' } },
	});
	const text = `packages:\n  - packages/*\n\n${AGE}${KEY}:\n  - '@acme/*'\n  - 'acme-engine*'\n`;
	expect(drift(text, acme).map((d) => d.fix)).toStrictEqual([
		'minimumReleaseAgeExclude: acme-engine@2.0.0',
	]);
});
