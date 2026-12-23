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
// Репозиторий, в котором ссылки — только те, что даёт тест.
const repoOf = (files: Files, c: Canon = CANON) =>
	testRepo(c, { 'packages/catalog-refs/package.json': null, 'package.json': '{}', ...files });
// Что sync переведёт и что останется отчётом: цели находок правила из plan и из report.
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
])('sameLine: %s и %s — %p', (a, b, same) => {
	expect(sameLine(a, b)).toBe(same);
});

test('пара переводится целиком: ссылки обоих package.json и запись чужого каталога', () => {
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
])('каталог default под ключом %s: свой путь удаления', (_, tail, path) => {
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

test('запись без ссылок уходит', () => {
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
		'другой мажор',
		{ 'pnpm-workspace.yaml': ui('react: 18.3.1') },
		[refFinding(), entryFinding('18.3.1')],
	],
	[
		'ссылка из overrides',
		{ 'pnpm-workspace.yaml': `${WS}overrides:\n  foo>react: catalog:ui\n` },
		PAIR,
	],
	[
		'ссылка из pnpm.overrides',
		{ 'package.json': '{ "pnpm": { "overrides": { "foo>react@19": "catalog:ui" } } }' },
		PAIR,
	],
	['якорь на записи', { 'pnpm-workspace.yaml': `${ui('react: &r ^19.0.0')}own: *r\n` }, PAIR],
	['якорь на каталоге', { 'pnpm-workspace.yaml': WS.replace('ui:', 'ui: &u') }, PAIR],
	[
		'каталог под ссылкой',
		{ 'pnpm-workspace.yaml': `${HEAD}base: &b\n  react: ^19.0.0\ncatalogs:\n  ui: *b\n` },
		PAIR,
	],
	['ссылка есть, записи нет', { 'pnpm-workspace.yaml': ui('lodash: 4.17.21') }, [refFinding()]],
	['ссылка есть, запись пустая', { 'pnpm-workspace.yaml': ui('react:') }, [refFinding()]],
	['другой package.json не разобрался', { [B]: '{' }, PAIR],
])('не переводится, находки без правки: %s', (_, files, findings) => {
	expect(outcome({ ...REACT, ...files })).toStrictEqual({ moved: [], reported: findings });
});

test('не переводится пакет в двух группах канона: обе названы', () => {
	const c = canonWith({ dev: { react: '19.3.1' }, libs: { react: '19.3.1' } }, 'catalog-source');
	expect(outcome(REACT, [], c)).toStrictEqual({
		moved: [],
		reported: [
			refFinding('"catalog:dev" or "catalog:libs"'),
			entryFinding('^19.0.0', '"dev" or "libs"'),
		],
	});
});

test('пакет в двух чужих каталогах: каждая пара переводится сама по себе', () => {
	const ws = `${ui('react: ^19.0.0')}  old:\n    react: 19.1.0\n  older:\n    react: 18.3.1\n`;
	const { moved, reported } = outcome({ ...REACT, 'pnpm-workspace.yaml': ws });
	expect(moved).toStrictEqual([REF, ENTRY, 'catalogs.old.react']);
	expect(reported.map((f) => f.target)).toStrictEqual(['catalogs.older.react']);
});

test('ключ каталога или записи — не скаляр: пропускается', () => {
	const ws = `${HEAD}catalogs:\n  ? [ui]\n  : react: ^19.0.0\n  old:\n    ? [react]\n    : ^19.0.0\n`;
	expect(outcome({ 'pnpm-workspace.yaml': ws })).toStrictEqual({ moved: [], reported: [] });
});

test('не переводится каталог default, записанный двумя ключами', () => {
	const both = 'catalog:\n  react: ^19.0.0\ncatalogs:\n  default:\n    react: ^19.1.0\n';
	const { moved, reported } = outcome({ 'pnpm-workspace.yaml': HEAD + both });
	expect(moved).toStrictEqual([]);
	expect(reported.map((f) => f.message.split(' ')[1])).toStrictEqual(['^19.0.0', '^19.1.0']);
});

// `$имя` берёт версию из корневого package.json: перевод его ссылки сменил бы версию и в overrides.
test.each<[string, string, Record<string, string>, string[]]>([
	['foo>react: $react', 'foo>react: $react', { react: 'catalog:ui' }, ['react']],
	['tool: $react', 'tool: $react', { react: 'catalog:ui' }, ['react']],
	[
		'react-dom: $react',
		'react-dom: $react',
		{ react: 'catalog:ui', 'react-dom': 'catalog:ui' },
		['react', 'react-dom'],
	],
	['react: $react, корень — версия', 'react: $react', { react: '19.3.1' }, []],
	['react: $react, корень — другой каталог', 'react: $react', { react: 'catalog:legacy' }, []],
	['react: $none, в корне нет', 'react: $none', {}, []],
])('overrides берёт пару через корневой package.json: %s', (_, row, root, held) => {
	const files = {
		'pnpm-workspace.yaml': `${ui('react: ^19.0.0', 'react-dom: ^19.0.0')}overrides:\n  ${row}\n`,
		'package.json': deps(root),
	};
	const names = planCatalogMoves(repoOf(files), CANON, [])
		.filter((d) => d.change.kind === 'yaml-delete')
		.map((d) => d.target.replace('catalogs.ui.', ''));
	expect(names).toStrictEqual(['react', 'react-dom'].filter((n) => !held.includes(n)));
});

test('нет pnpm-workspace.yaml или он не разобрался — правок нет', () => {
	// Без файла читается только корневой package.json.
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

// Пары: ui.react переводится, ui.typescript — другой мажор. Находка приходит один раз: из plan или из report.
test('каждая находка приходит в check один раз: переводимая с правкой, непереводимая без', () => {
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

test('refsAfterMoves: переведённая ссылка — на каталоге канона, остальные прежние', () => {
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

// ── syncRepo на диске ──

const read = (dir: string, path = 'pnpm-workspace.yaml') => readFileSync(join(dir, path), 'utf8');
const codes = (dir: string, exceptions: Exception[] = [], c: Canon = CANON) =>
	check(loadRepo(dir, c), c, exceptions).map((f) => [f.code, f.target, f.suppressedBy?.reason]);

test('один sync сходится: ссылка, запись канона и чужой каталог — за один проход', () => {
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

test('лишняя запись канона под переводимой парой не удаляется, а приводится к версии канона', () => {
	const dir = repoDir({ ...REACT, 'pnpm-workspace.yaml': `${WS}  libs:\n    react: 19.1.0\n` });
	expect(syncRepo(dir, CANON, []).applied.map((d) => d.code)).toStrictEqual([
		'catalog-drift',
		'catalog-source',
		'catalog-source',
	]);
	expect(read(dir)).toBe(`${HEAD}catalogs:\n  libs:\n    react: 19.3.1\n`);
	expect(syncRepo(dir, CANON, []).applied).toStrictEqual([]);
});

test('отступы, порядок ключей и конец package.json прежние', () => {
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
	['без rule', undefined],
	['rule catalog-source', 'catalog-source'],
])('исключение пары (%s): ссылка и запись на месте, запись канона не нужна', (_, rule) => {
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

test('исключение пары, суженное до другого кода, перевода не держит', () => {
	const dir = repoDir(REACT);
	const e: Exception = { ...PAIR_HELD, rule: 'catalog-drift' };
	expect(syncRepo(dir, CANON, [e]).held).toStrictEqual([]);
	expect(read(dir, A)).toBe(deps({ react: 'catalog:libs' }));
	expect(codes(dir, [e])).toStrictEqual([['stale-exception', ENTRY, undefined]]);
	expect(syncRepo(dir, CANON, [e]).applied).toStrictEqual([]);
});

// Порознь находки пары не удерживаются, каким бы ни было исключение.
const SHAPES: Exception[] = [
	PAIR_HELD,
	{ ...PAIR_HELD, rule: 'catalog-source' },
	{ ...PAIR_HELD, rule: 'inline-version' },
	{ catalog: 'libs', name: 'react', rule: 'catalog-source', reason: 'r' },
	{ file: A, reason: 'r' },
	{ file: 'pnpm-workspace.yaml', reason: 'r' },
	{ file: 'pnpm-workspace.yaml', rule: 'catalog-source', reason: 'r' },
];
test.each(SHAPES)('находки пары удержаны или применены все вместе: %j', (e) => {
	const dir = repoDir({ ...REACT, [B]: deps({ react: 'catalog:ui' }, 'optionalDependencies') });
	const { applied, held } = syncRepo(dir, CANON, [e]);
	const pair = [applied, held].map((l) => l.filter((d) => d.code === 'catalog-source').length);
	expect(Math.max(...pair)).toBe(3);
	expect(Math.min(...pair)).toBe(0);
	expect(syncRepo(dir, CANON, [e]).applied).toStrictEqual([]);
});

test('правило catalog-source у канона выключено: ссылка на месте, запись канона не создаётся', () => {
	const off = canonWith(CATALOGS);
	const dir = repoDir(REACT);
	expect(syncRepo(dir, off, []).applied).toStrictEqual([]);
	expect([read(dir), read(dir, A)]).toStrictEqual([WS, REACT[A] as string]);
	expect(codes(dir, [], off)).toStrictEqual([]);
});

// Исключение на записи канона: ссылка не уходит на запись, которой не будет или которую держат на своей версии.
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
	'исключение записи канона, rule %p, запись %s: пара переводится — %p (ещё ссылка на libs — %p)',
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
			// Находки пары остаются отчётом, и исключение от sync не протухает.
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

test('исключение на другой пакет или другой каталог канона перевода не держит', () => {
	for (const at of [
		{ catalog: 'libs', name: 'react-dom' },
		{ catalog: 'dev', name: 'react' },
	]) {
		expect(outcome(REACT, [{ ...at, reason: 'r' }]).moved).toStrictEqual([REF, ENTRY]);
	}
});

test.each([
	['libs: *base', `base: &base\n  react: 19.1.0\n${WS}  libs: *base\n`, 'ui'],
	['libs: *base, версия канона', `base: &base\n  react: 19.3.1\n${WS}  libs: *base\n`, 'ui'],
	['libs: *none', `${WS}  libs: *none\n`, 'ui'],
	[
		'catalogs: *all',
		'all: &all\n  own:\n    a: 1.0.0\ncatalogs: *all\ncatalog:\n  react: ^19.0.0\n',
		'default',
	],
])(
	'каталог канона под ссылкой YAML (%s): пара остаётся отчётом, sync не пишет',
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

// Тег образа следует за записью react каталога libs.
const IMAGE = { image: 'example.test/ui', tagPrefix: 'v', catalog: 'libs', package: 'react' };
const TAGS = testCanon({
	catalogs: CATALOGS,
	settings: {
		...TEST_SETTINGS,
		rules: { 'catalog-source': {}, 'toolchain-pin': { images: [IMAGE] } },
	},
});
test.each<[string, Exception, string]>([
	// Ненужная сейчас запись после перевода нужна: catalog-unused её не держит, и тег уходит в том же sync.
	[
		'запись, rule catalog-unused',
		{ catalog: 'libs', name: 'react', rule: 'catalog-unused', reason: 'r' },
		'19.3.1',
	],
	// Под удержанную запись пара не переводится: запись остаётся ненужной, исключение держит её и тег.
	['запись, без rule', { catalog: 'libs', name: 'react', reason: 'r' }, '19.1.0'],
])('тег образа и запись канона решаются по одним ссылкам: исключение — %s', (_, e, version) => {
	const dir = repoDir({
		...REACT,
		'pnpm-workspace.yaml': `${WS}  libs:\n    react: 19.1.0\n`,
		'a.Dockerfile': 'FROM example.test/ui:v19.1.0\n',
	});
	syncRepo(dir, TAGS, [e]);
	expect(read(dir)).toContain(`  libs:\n    react: ${version}\n`);
	expect(read(dir, 'a.Dockerfile')).toBe(`FROM example.test/ui:v${version}\n`);
	expect(syncRepo(dir, TAGS, [e]).applied).toStrictEqual([]);
});

test('тег образа: удержанная пара не делает запись нужной', () => {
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
