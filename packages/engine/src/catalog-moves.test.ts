import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import type { Canon } from './canon.ts';
import { planCatalogMoves, refsAfterMoves, sameLine } from './catalog-moves.ts';
import { checkCatalogSource } from './catalog-source.ts';
import { check, syncRepo } from './check.ts';
import type { Exception } from './exceptions.ts';
import type { Drift, Finding, FindingCode } from './findings.ts';
import { loadRepo } from './repo.ts';
import type { RuleName } from './rule-settings.ts';
import { repoDir, testCanon, testRepo } from './testkit.ts';
import { rulesOnly, TEST_SETTINGS } from './testkit-sources.ts';

const CATALOGS: Canon['catalogs'] = {
	dev: { typescript: '7.1.2' },
	libs: { react: '19.3.1', 'react-dom': '19.3.1' },
};
const canonWith = (catalogs: Canon['catalogs'] = CATALOGS, ...names: RuleName[]) =>
	testCanon({ catalogs, settings: { ...TEST_SETTINGS, rules: rulesOnly(...names) } });
const CANON = canonWith(CATALOGS, 'catalog-source');

type Files = Parameters<typeof testRepo>[1];
// A repository whose only references are those the test gives.
const repoOf = (files: Files, c: Canon = CANON) =>
	testRepo(c, { 'packages/catalog-refs/package.json': null, 'package.json': '{}', ...files });
// What sync will move and what stays a report: the rule's finding targets from plan and from report.
const outcome = (files: Files, exceptions: Exception[] = [], c: Canon = CANON) => ({
	moved: planCatalogMoves(repoOf(files, c), c, exceptions).map((d) => d.target),
	reported: checkCatalogSource(repoOf(files, c), c, exceptions),
});

const HEAD = 'packages:\n  - packages/*\n';
const ui = (...rows: string[]) =>
	`${HEAD}catalogs:\n  ui:\n${rows.map((r) => `    ${r}\n`).join('')}`;
const deps = (refs: Record<string, string>, section = 'dependencies') =>
	JSON.stringify({ [section]: refs });
const A = 'packages/a/package.json';
const B = 'packages/b/package.json';
const REACT = { 'pnpm-workspace.yaml': ui('react: ^19.0.0'), [A]: deps({ react: 'catalog:ui' }) };
const REF = `${A}:react`;
const ENTRY = 'catalogs.ui.react';

test.each<[string, string, boolean]>([
	['8.3.8', '8.4.5', true],
	['^3.9.2', '3.11.3', true],
	['~8.3.0', '8.4.5', true],
	['8.4.5', '8.3.8', true],
	['8', '8.4.5', true],
	['8.3', '8.4.5', true],
	['1.7.1', '1.8.0', true],
	['19.0.0-rc.1', '19.3.1', true],
	['0.7.1', '0.7.4', true],
	['^0.7', '0.7.4', true],
	['0.7.1', '0.8.0', false],
	['5.9.3', '7.1.2', false],
	['18.3.1', '8.3.1', false],
	['8.3.1', '18.3.1', false],
	['^18 || ^19', '19.3.1', false],
	['^19 || ^18', '19.3.1', false],
	['>=5 <8', '7.1.2', false],
	['8.x', '8.4.5', false],
	['8.4.5.1', '8.4.5', false],
	['latest', '7.1.2', false],
	['latest', 'latest', false],
	['npm:x@1.0.0', '1.0.0', false],
	['0', '0.7.1', false],
	['0', '0', false],
])('sameLine: %s and %s give %p', (a, b, same) => {
	expect(sameLine(a, b)).toBe(same);
});

test('a pair is moved as a whole: references of both package.json files and the foreign catalog entry', () => {
	const files = { ...REACT, [B]: deps({ react: 'catalog: ui ' }, 'peerDependencies') };
	const base = { code: 'catalog-source', catalog: 'ui', name: 'react' } as const;
	const expected: Drift[] = [
		{
			...base,
			target: 'packages/a/package.json:react',
			message: 'react is declared as "catalog:ui" instead of "catalog:libs"',
			fix: 'packages/a/package.json: react catalog:ui → catalog:libs',
			change: {
				kind: 'json-set',
				file: 'packages/a/package.json',
				path: ['dependencies', 'react'],
				value: 'catalog:libs',
			},
		},
		{
			...base,
			target: 'packages/b/package.json:react',
			message: 'react is declared as "catalog: ui " instead of "catalog:libs"',
			fix: 'packages/b/package.json: react catalog: ui  → catalog:libs',
			change: {
				kind: 'json-set',
				file: 'packages/b/package.json',
				path: ['peerDependencies', 'react'],
				value: 'catalog:libs',
			},
		},
		{
			...base,
			target: 'catalogs.ui.react',
			message: 'react ^19.0.0 is also an entry of catalog "ui": the canon keeps it in "libs"',
			fix: 'catalog ui.react: ^19.0.0 → —',
			change: {
				kind: 'yaml-delete',
				file: 'pnpm-workspace.yaml',
				path: ['catalogs', 'ui', 'react'],
			},
		},
	];
	expect(planCatalogMoves(repoOf(files), CANON, [])).toStrictEqual(expected);
	expect(checkCatalogSource(repoOf(files), CANON, [])).toStrictEqual([]);
});

test.each([
	['catalog', 'catalog:\n  react: ^19.0.0\n', ['catalog', 'react']],
	['catalogs.default', 'catalogs:\n  default:\n    react: ^19.0.0\n', undefined],
])('the default catalog under the key %s has its own deletion path', (_, tail, path) => {
	const files = { 'pnpm-workspace.yaml': HEAD + tail, [A]: deps({ react: 'catalog:' }) };
	expect(planCatalogMoves(repoOf(files), CANON, []).map((d) => [d.fix, d.change])).toStrictEqual([
		[
			'packages/a/package.json: react catalog: → catalog:libs',
			{ kind: 'json-set', file: A, path: ['dependencies', 'react'], value: 'catalog:libs' },
		],
		[
			'catalog default.react: ^19.0.0 → —',
			{
				kind: 'yaml-delete',
				file: 'pnpm-workspace.yaml',
				path: path ?? ['catalogs', 'default', 'react'],
			},
		],
	]);
});

test('an entry without references is removed', () => {
	expect(outcome({ 'pnpm-workspace.yaml': REACT['pnpm-workspace.yaml'] })).toStrictEqual({
		moved: [ENTRY],
		reported: [],
	});
});

const refFinding = (own = '"catalog:libs"') => ({
	code: 'catalog-source' as const,
	target: REF,
	message: `react is declared as "catalog:ui" instead of ${own}`,
	catalog: 'ui',
	name: 'react',
});
const entryFinding = (version = '^19.0.0', own = '"libs"') => ({
	code: 'catalog-source' as const,
	target: ENTRY,
	message: `react ${version} is also an entry of catalog "ui": the canon keeps it in ${own}`,
	catalog: 'ui',
	name: 'react',
});
const PAIR = [refFinding(), entryFinding()];
const WS = REACT['pnpm-workspace.yaml'];

test.each<[string, Files, Finding[]]>([
	[
		'another major',
		{ 'pnpm-workspace.yaml': ui('react: 18.3.1') },
		[refFinding(), entryFinding('18.3.1')],
	],
	[
		'a reference from overrides',
		{ 'pnpm-workspace.yaml': `${WS}overrides:\n  foo>react: catalog:ui\n` },
		PAIR,
	],
	[
		'a reference from pnpm.overrides',
		{ 'package.json': '{ "pnpm": { "overrides": { "foo>react@19": "catalog:ui" } } }' },
		PAIR,
	],
	[
		'an anchor on the entry',
		{ 'pnpm-workspace.yaml': `${ui('react: &r ^19.0.0')}own: *r\n` },
		PAIR,
	],
	['an anchor on the catalog', { 'pnpm-workspace.yaml': WS.replace('ui:', 'ui: &u') }, PAIR],
	[
		'a catalog behind an alias',
		{ 'pnpm-workspace.yaml': `${HEAD}base: &b\n  react: ^19.0.0\ncatalogs:\n  ui: *b\n` },
		PAIR,
	],
	['a reference but no entry', { 'pnpm-workspace.yaml': ui('lodash: 4.17.21') }, [refFinding()]],
	['a reference and an empty entry', { 'pnpm-workspace.yaml': ui('react:') }, [refFinding()]],
	['another package.json does not parse', { [B]: '{' }, PAIR],
])('not moved, findings without an edit: %s', (_, files, findings) => {
	expect(outcome({ ...REACT, ...files })).toStrictEqual({ moved: [], reported: findings });
});

test('a package in two canon groups is not moved: both are named', () => {
	const c = canonWith({ dev: { react: '19.3.1' }, libs: { react: '19.3.1' } }, 'catalog-source');
	expect(outcome(REACT, [], c)).toStrictEqual({
		moved: [],
		reported: [
			refFinding('"catalog:dev" or "catalog:libs"'),
			entryFinding('^19.0.0', '"dev" or "libs"'),
		],
	});
});

test('a package in two foreign catalogs: each pair is moved on its own', () => {
	const ws = `${ui('react: ^19.0.0')}  old:\n    react: 19.1.0\n  older:\n    react: 18.3.1\n`;
	const { moved, reported } = outcome({ ...REACT, 'pnpm-workspace.yaml': ws });
	expect(moved).toStrictEqual([REF, ENTRY, 'catalogs.old.react']);
	expect(reported.map((f) => f.target)).toStrictEqual(['catalogs.older.react']);
});

test('a catalog or entry key that is not a scalar is skipped', () => {
	const ws = `${HEAD}catalogs:\n  ? [ui]\n  : react: ^19.0.0\n  old:\n    ? [react]\n    : ^19.0.0\n`;
	expect(outcome({ 'pnpm-workspace.yaml': ws })).toStrictEqual({ moved: [], reported: [] });
});

test('a default catalog written under two keys is not moved', () => {
	const both = 'catalog:\n  react: ^19.0.0\ncatalogs:\n  default:\n    react: ^19.1.0\n';
	const { moved, reported } = outcome({ 'pnpm-workspace.yaml': HEAD + both });
	expect(moved).toStrictEqual([]);
	expect(reported.map((f) => f.message.split(' ')[1])).toStrictEqual(['^19.0.0', '^19.1.0']);
});

// `$name` takes the version from the root package.json: moving its reference would change the version in overrides too.
test.each<[string, string, Record<string, string>, string[]]>([
	['foo>react: $react', 'foo>react: $react', { react: 'catalog:ui' }, ['react']],
	['tool: $react', 'tool: $react', { react: 'catalog:ui' }, ['react']],
	[
		'react-dom: $react',
		'react-dom: $react',
		{ react: 'catalog:ui', 'react-dom': 'catalog:ui' },
		['react', 'react-dom'],
	],
	['react: $react, the root holds a version', 'react: $react', { react: '19.3.1' }, []],
	[
		'react: $react, the root holds another catalog',
		'react: $react',
		{ react: 'catalog:legacy' },
		[],
	],
	['react: $none, absent in the root', 'react: $none', {}, []],
])('overrides holds a pair through the root package.json: %s', (_, row, root, held) => {
	const files = {
		'pnpm-workspace.yaml': `${ui('react: ^19.0.0', 'react-dom: ^19.0.0')}overrides:\n  ${row}\n`,
		'package.json': deps(root),
	};
	const names = planCatalogMoves(repoOf(files), CANON, [])
		.filter((d) => d.change.kind === 'yaml-delete')
		.map((d) => d.target.replace('catalogs.ui.', ''));
	expect(names).toStrictEqual(['react', 'react-dom'].filter((n) => !held.includes(n)));
});

test('pnpm-workspace.yaml is absent or does not parse: no edits', () => {
	// Without the file only the root package.json is read.
	const root = { 'package.json': deps({ react: 'catalog:ui' }), 'pnpm-workspace.yaml': null };
	expect(outcome(root)).toStrictEqual({
		moved: [],
		reported: [],
	});
	expect(outcome({ ...REACT, 'pnpm-workspace.yaml': 'a: [\n' })).toStrictEqual({
		moved: [],
		reported: [refFinding()],
	});
});

// Pairs: ui.react is moved, ui.typescript is another major. A finding comes once: from plan or from report.
test('each finding comes to check once: a movable one with an edit, an immovable one without', () => {
	const files = {
		'pnpm-workspace.yaml': `${ui('react: ^19.0.0', 'typescript: 5.9.3')}  libs:\n    react: 19.3.1\n`,
		[A]: deps({ react: 'catalog:ui', typescript: 'catalog:ui' }),
	};
	expect(
		check(repoOf(files), CANON, []).map((f) => [f.code, f.target, 'change' in f]),
	).toStrictEqual([
		['catalog-source', REF, true],
		['catalog-source', ENTRY, true],
		['catalog-source', `${A}:typescript`, false],
		['catalog-source', 'catalogs.ui.typescript', false],
	]);
});

const PAIR_HELD: Exception = { catalog: 'ui', name: 'react', reason: 'r' };

test('refsAfterMoves: a moved reference is on the canon catalog, the others are as before', () => {
	const files = {
		'pnpm-workspace.yaml': `${ui('react: ^19.0.0', 'typescript: 5.9.3')}overrides:\n  ms: catalog:ui\n`,
		[A]: JSON.stringify({
			dependencies: { react: 'catalog:ui', typescript: 'catalog:ui' },
			peerDependencies: { react: 'catalog:old' },
		}),
		[B]: deps({ react: 'catalog:ui', 'react-dom': 'catalog:ui' }),
		'packages/c/package.json': deps({ react: 'catalog:old' }),
	};
	const after = (exceptions: Exception[]) =>
		refsAfterMoves(repoOf(files), CANON, exceptions).map(
			(r) => `${r.file} ${r.section} ${r.name} ← ${r.catalog}`,
		);
	const rest = (react: string) => [
		`${A} dependencies react ← ${react}`,
		`${A} dependencies typescript ← ui`,
		`${A} peerDependencies react ← old`,
		`${B} dependencies react ← ${react}`,
		`${B} dependencies react-dom ← ui`,
		'packages/c/package.json dependencies react ← old',
		'pnpm-workspace.yaml overrides ms ← ui',
	];
	expect(after([])).toStrictEqual(rest('libs'));
	expect(after([PAIR_HELD])).toStrictEqual(rest('ui'));
	expect(after([{ ...PAIR_HELD, rule: 'catalog-source' }])).toStrictEqual(rest('ui'));
	expect(after([{ ...PAIR_HELD, rule: 'catalog-drift' }])).toStrictEqual(rest('libs'));
	expect(after([{ ...PAIR_HELD, catalog: 'old' }])).toStrictEqual(rest('libs'));
});

// ── syncRepo on disk ──

const read = (dir: string, path = 'pnpm-workspace.yaml') => readFileSync(join(dir, path), 'utf8');
const codes = (dir: string, exceptions: Exception[] = [], c: Canon = CANON) =>
	check(loadRepo(dir, c), c, exceptions).map((f) => [f.code, f.target, f.suppressedBy?.reason]);

test('one sync converges: the reference, the canon entry and the foreign catalog in one pass', () => {
	const dir = repoDir(REACT);
	expect(codes(dir)).toStrictEqual([
		['catalog-missing', 'catalogs.libs.react', undefined],
		['catalog-source', REF, undefined],
		['catalog-source', ENTRY, undefined],
	]);
	expect(syncRepo(dir, CANON, []).applied.map((d) => d.fix)).toStrictEqual([
		'catalog libs.react: — → 19.3.1',
		`${A}: react catalog:ui → catalog:libs`,
		'catalog ui.react: ^19.0.0 → —',
	]);
	const after = `${HEAD}catalogs:\n  libs:\n    react: 19.3.1\n`;
	expect(read(dir)).toBe(after);
	expect(read(dir, A)).toBe(deps({ react: 'catalog:libs' }));
	expect(codes(dir)).toStrictEqual([]);
	expect(syncRepo(dir, CANON, [])).toStrictEqual({ applied: [], held: [] });
	expect(read(dir)).toBe(after);
});

test('an extra canon entry under a movable pair is not deleted but brought to the canon version', () => {
	const dir = repoDir({ ...REACT, 'pnpm-workspace.yaml': `${WS}  libs:\n    react: 19.1.0\n` });
	expect(syncRepo(dir, CANON, []).applied.map((d) => d.code)).toStrictEqual([
		'catalog-drift',
		'catalog-source',
		'catalog-source',
	]);
	expect(read(dir)).toBe(`${HEAD}catalogs:\n  libs:\n    react: 19.3.1\n`);
	expect(syncRepo(dir, CANON, []).applied).toStrictEqual([]);
});

test('indentation, key order and the end of package.json are unchanged', () => {
	const text = `{
   "peerDependencies": { "react":"catalog:ui",   "b": "1" },
   "name": "a",
\t"devDependencies": {
\t\t"react" : "catalog:ui",
\t\t"@scope/x": "catalog:ui"
\t}
}`;
	const dir = repoDir({ ...REACT, [A]: text });
	syncRepo(dir, CANON, []);
	expect(read(dir, A)).toBe(text.replaceAll(/("react" ?:\s?)"catalog:ui"/g, '$1"catalog:libs"'));
});

test.each<[string, FindingCode | undefined]>([
	['without rule', undefined],
	['rule catalog-source', 'catalog-source'],
])('a pair exception (%s): reference and entry stay, the canon entry is not needed', (_, rule) => {
	const dir = repoDir(REACT);
	const e: Exception = { ...PAIR_HELD, ...(rule && { rule }) };
	const { applied, held } = syncRepo(dir, CANON, [e]);
	expect(applied).toStrictEqual([]);
	expect(held.map((d) => d.target)).toStrictEqual([REF, ENTRY]);
	expect([read(dir), read(dir, A)]).toStrictEqual([WS, REACT[A] as string]);
	expect(codes(dir, [e])).toStrictEqual([
		['catalog-source', REF, 'r'],
		['catalog-source', ENTRY, 'r'],
	]);
});

test('a pair exception narrowed to another code does not hold the move', () => {
	const dir = repoDir(REACT);
	const e: Exception = { ...PAIR_HELD, rule: 'catalog-drift' };
	expect(syncRepo(dir, CANON, [e]).held).toStrictEqual([]);
	expect(read(dir, A)).toBe(deps({ react: 'catalog:libs' }));
	expect(codes(dir, [e])).toStrictEqual([['stale-exception', ENTRY, undefined]]);
	expect(syncRepo(dir, CANON, [e]).applied).toStrictEqual([]);
});

// The findings of a pair are never held separately, whatever the exception.
const SHAPES: Exception[] = [
	PAIR_HELD,
	{ ...PAIR_HELD, rule: 'catalog-source' },
	{ ...PAIR_HELD, rule: 'inline-version' },
	{ catalog: 'libs', name: 'react', rule: 'catalog-source', reason: 'r' },
	{ file: A, reason: 'r' },
	{ file: 'pnpm-workspace.yaml', reason: 'r' },
	{ file: 'pnpm-workspace.yaml', rule: 'catalog-source', reason: 'r' },
];
test.each(SHAPES)('the pair findings are held or applied all together: %j', (e) => {
	const dir = repoDir({ ...REACT, [B]: deps({ react: 'catalog:ui' }, 'optionalDependencies') });
	const { applied, held } = syncRepo(dir, CANON, [e]);
	const pair = [applied, held].map((l) => l.filter((d) => d.code === 'catalog-source').length);
	expect(Math.max(...pair)).toBe(3);
	expect(Math.min(...pair)).toBe(0);
	expect(syncRepo(dir, CANON, [e]).applied).toStrictEqual([]);
});

test('the canon has the catalog-source rule off: the reference stays, the canon entry is not created', () => {
	const off = canonWith(CATALOGS);
	const dir = repoDir(REACT);
	expect(syncRepo(dir, off, []).applied).toStrictEqual([]);
	expect([read(dir), read(dir, A)]).toStrictEqual([WS, REACT[A] as string]);
	expect(codes(dir, [], off)).toStrictEqual([]);
});

// An exception on a canon entry: a reference does not move to an entry that will not exist or is held at its own version.
const LIBS = { none: '', own: '    react: 18.3.1\n', same: '    react: 19.3.1\n' };
type Libs = keyof typeof LIBS;
const KEEP: [FindingCode | undefined, Libs, boolean][] = [
	[undefined, 'none', false],
	[undefined, 'own', false],
	[undefined, 'same', false],
	['catalog-drift', 'none', false],
	['catalog-drift', 'own', false],
	['catalog-drift', 'same', false],
	['catalog-missing', 'none', false],
	['catalog-missing', 'own', true],
	['catalog-missing', 'same', true],
	['catalog-unused', 'none', true],
	['catalog-unused', 'own', true],
	['catalog-unused', 'same', true],
	['release-age-exclude', 'none', true],
];
test.each(KEEP.flatMap(([...row]) => [[...row, false] as const, [...row, true] as const]))(
	'a canon entry exception, rule %p, entry %s: the pair is moved: %p (another reference to libs: %p)',
	(rule, libs, moves, used) => {
		const row = LIBS[libs];
		const dir = repoDir({
			...REACT,
			'pnpm-workspace.yaml': WS + (row && `  libs:\n${row}`),
			...(used && { [B]: deps({ react: 'catalog:libs' }) }),
		});
		const e: Exception = { catalog: 'libs', name: 'react', reason: 'r', ...(rule && { rule }) };
		const before = codes(dir, [e]);
		const { applied } = syncRepo(dir, CANON, [e]);
		expect(applied.map((d) => d.target).filter((t) => t === REF || t === ENTRY)).toStrictEqual(
			moves ? [REF, ENTRY] : [],
		);
		expect(read(dir, A)).toBe(deps({ react: moves ? 'catalog:libs' : 'catalog:ui' }));
		expect(read(dir).includes('react: ^19.0.0')).toBe(!moves);
		if (moves) expect(read(dir)).toContain('  libs:\n    react: 19.3.1\n');
		else {
			// The pair findings stay a report, and sync does not make the exception stale.
			const pair = codes(dir, [e]).filter(([code]) => code === 'catalog-source');
			expect(pair).toStrictEqual([
				['catalog-source', REF, undefined],
				['catalog-source', ENTRY, undefined],
			]);
			const stale = (list: typeof before) => list.some(([code]) => code === 'stale-exception');
			if (rule === undefined) expect(stale(codes(dir, [e]))).toBe(stale(before));
		}
		const once = read(dir);
		expect(syncRepo(dir, CANON, [e]).applied).toStrictEqual([]);
		expect(read(dir)).toBe(once);
	},
);

test('an exception on another package or another canon catalog does not hold the move', () => {
	for (const at of [
		{ catalog: 'libs', name: 'react-dom' },
		{ catalog: 'dev', name: 'react' },
	]) {
		expect(outcome(REACT, [{ ...at, reason: 'r' }]).moved).toStrictEqual([REF, ENTRY]);
	}
});

test.each([
	['libs: *base', `base: &base\n  react: 19.1.0\n${WS}  libs: *base\n`, 'ui'],
	['libs: *base, the canon version', `base: &base\n  react: 19.3.1\n${WS}  libs: *base\n`, 'ui'],
	['libs: *none', `${WS}  libs: *none\n`, 'ui'],
	[
		'catalogs: *all',
		'all: &all\n  own:\n    a: 1.0.0\ncatalogs: *all\ncatalog:\n  react: ^19.0.0\n',
		'default',
	],
])(
	'a canon catalog behind a YAML alias (%s): the pair stays a report, sync does not write',
	(_, text, from) => {
		const pkg = deps({ react: `catalog:${from}` });
		const dir = repoDir({ 'pnpm-workspace.yaml': text, [A]: pkg });
		expect(syncRepo(dir, CANON, []).applied).toStrictEqual([]);
		expect([read(dir), read(dir, A)]).toStrictEqual([text, pkg]);
		expect(codes(dir)).toStrictEqual([
			['catalog-source', REF, undefined],
			['catalog-source', `catalogs.${from}.react`, undefined],
		]);
	},
);

// The image tag follows the react entry of the libs catalog.
const IMAGE = { image: 'example.test/ui', tagPrefix: 'v', catalog: 'libs', package: 'react' };
const TAGS = testCanon({
	catalogs: CATALOGS,
	settings: {
		...TEST_SETTINGS,
		rules: { 'catalog-source': {}, 'toolchain-pin': { images: [IMAGE] } },
	},
});
test.each<[string, Exception, string]>([
	// An entry not needed now is needed after the move: catalog-unused does not hold it, and the tag moves in the same sync.
	[
		'the entry, rule catalog-unused',
		{ catalog: 'libs', name: 'react', rule: 'catalog-unused', reason: 'r' },
		'19.3.1',
	],
	// A pair is not moved onto a held entry: the entry stays unneeded, the exception holds it and the tag.
	['the entry, without rule', { catalog: 'libs', name: 'react', reason: 'r' }, '19.1.0'],
])(
	'the image tag and the canon entry are decided by the same references: exception on %s',
	(_, e, version) => {
		const dir = repoDir({
			...REACT,
			'pnpm-workspace.yaml': `${WS}  libs:\n    react: 19.1.0\n`,
			'a.Dockerfile': 'FROM example.test/ui:v19.1.0\n',
		});
		syncRepo(dir, TAGS, [e]);
		expect(read(dir)).toContain(`  libs:\n    react: ${version}\n`);
		expect(read(dir, 'a.Dockerfile')).toBe(`FROM example.test/ui:v${version}\n`);
		expect(syncRepo(dir, TAGS, [e]).applied).toStrictEqual([]);
	},
);

test('image tag: a held pair does not make the entry needed', () => {
	const dir = repoDir({
		...REACT,
		'pnpm-workspace.yaml': `${WS}  libs:\n    react: 19.1.0\n`,
		'a.Dockerfile': 'FROM example.test/ui:v19.1.0\n',
	});
	const held: Exception[] = [
		PAIR_HELD,
		{ catalog: 'libs', name: 'react', rule: 'catalog-unused', reason: 'keep' },
	];
	expect(syncRepo(dir, TAGS, held).applied).toStrictEqual([]);
	expect(read(dir, 'a.Dockerfile')).toBe('FROM example.test/ui:v19.1.0\n');
	expect(codes(dir, held, TAGS)).toStrictEqual([
		['catalog-unused', 'catalogs.libs.react', 'keep'],
		['catalog-source', REF, 'r'],
		['catalog-source', ENTRY, 'r'],
	]);
});
