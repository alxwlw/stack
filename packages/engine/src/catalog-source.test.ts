import { expect, test } from 'bun:test';

import type { Canon } from './canon.ts';
import { check, syncRepo } from './check.ts';
import type { Exception } from './exceptions.ts';
import type { Drift } from './findings.ts';
import type { RuleName } from './rule-settings.ts';
import { catalogRefsFiles, repoDir, testCanon, testRepo } from './testkit.ts';
import { rulesOnly, TEST_SETTINGS } from './testkit-sources.ts';

const CATALOGS: Canon['catalogs'] = {
	dev: { typescript: '7.0.2', oxlint: '1.83.0' },
	libs: { react: '19.2.7' },
};

const canonWith = (names: RuleName[], catalogs: Canon['catalogs'] = CATALOGS) =>
	testCanon({ catalogs, settings: { ...TEST_SETTINGS, rules: rulesOnly(...names) } });

const CANON = canonWith(['catalog-source']);

// Находки без дрейфа записей канона: правило ищет только чужие источники.
const found = (
	files: Record<string, string | null>,
	exceptions: Exception[] = [],
	c: Canon = CANON,
) =>
	check(testRepo(c, files), c, exceptions).filter(
		(f) => f.code !== 'catalog-missing' && f.code !== 'catalog-drift',
	);

const HEAD = 'packages:\n  - packages/*\n\n';
const WS_DEV = `${HEAD}catalogs:\n  dev:\n    typescript: 7.0.2\n    oxlint: 1.83.0\n`;
const WS = `${WS_DEV}  libs:\n    react: 19.2.7\n`;

const pkg = (deps: string, section = 'devDependencies') =>
	`{ "name": "a", "${section}": { ${deps} } }`;

test('голое catalog: и чужой каталог — по находке на ссылку, адрес — чужой каталог', () => {
	expect(
		found({
			'pnpm-workspace.yaml': WS,
			'packages/a/package.json':
				'{ "name": "a", "dependencies": { "react": "catalog:legacy" }, "devDependencies": { "typescript": "catalog:", "lodash": "catalog:" } }',
		}),
	).toStrictEqual([
		{
			code: 'catalog-source',
			target: 'packages/a/package.json:react',
			message: 'react is declared as "catalog:legacy" instead of "catalog:libs"',
			catalog: 'legacy',
			name: 'react',
		},
		{
			code: 'catalog-source',
			target: 'packages/a/package.json:typescript',
			message: 'typescript is declared as "catalog:" instead of "catalog:dev"',
			catalog: 'default',
			name: 'typescript',
		},
	]);
});

test('catalog:default — находка с каталогом default, в сообщении ссылка как написана', () => {
	expect(
		found({
			'pnpm-workspace.yaml': WS,
			'packages/a/package.json': pkg('"typescript": "catalog:default"'),
		}),
	).toStrictEqual([
		{
			code: 'catalog-source',
			target: 'packages/a/package.json:typescript',
			message: 'typescript is declared as "catalog:default" instead of "catalog:dev"',
			catalog: 'default',
			name: 'typescript',
		},
	]);
});

test.each([
	['ключ catalog', 'catalog:\n  typescript: 7.1.0-beta\n', 'default', ['catalog']],
	[
		'catalogs.default',
		'  default:\n    typescript: 7.1.0-beta\n',
		'default',
		['catalogs', 'default'],
	],
	['другой каталог', '  legacy:\n    typescript: 7.1.0-beta\n', 'legacy', ['catalogs', 'legacy']],
	[
		'другая группа канона',
		'  libs:\n    react: 19.2.7\n    typescript: 7.1.0-beta\n',
		'libs',
		['catalogs', 'libs'],
	],
])('та же запись в чужом каталоге (%s) — находка с удалением записи', (_, tail, catalog, at) => {
	const moved: Drift = {
		code: 'catalog-source',
		target: `catalogs.${catalog}.typescript`,
		message: `typescript 7.1.0-beta is also an entry of catalog "${catalog}": the canon keeps it in "dev"`,
		catalog,
		name: 'typescript',
		fix: `catalog ${catalog}.typescript: 7.1.0-beta → —`,
		change: { kind: 'yaml-delete', file: 'pnpm-workspace.yaml', path: [...at, 'typescript'] },
	};
	expect(found({ 'pnpm-workspace.yaml': `${WS_DEV}${tail}` })).toStrictEqual([moved]);
});

test.each([
	['catalog:dev', '"typescript": "catalog:dev"'],
	['пробелы вокруг имени', '"typescript": "catalog:  dev "'],
	['workspace:*', '"typescript": "workspace:*"'],
	['версия напрямую — это inline-version', '"typescript": "5.9.3"'],
	['npm-псевдоним', '"typescript": "npm:typescript@5"'],
	['число вместо версии', '"typescript": 5'],
	['null вместо версии', '"typescript": null'],
	['имя constructor', '"constructor": "catalog:"'],
])('не находка: %s', (_, deps) => {
	expect(found({ 'pnpm-workspace.yaml': WS, 'packages/a/package.json': pkg(deps) })).toStrictEqual(
		[],
	);
});

test.each(['peerDependencies', 'optionalDependencies'])('%s читается', (section) => {
	expect(
		found({
			'pnpm-workspace.yaml': WS,
			'packages/a/package.json': pkg('"typescript": "catalog:"', section),
		}),
	).toStrictEqual([
		{
			code: 'catalog-source',
			target: 'packages/a/package.json:typescript',
			message: 'typescript is declared as "catalog:" instead of "catalog:dev"',
			catalog: 'default',
			name: 'typescript',
		},
	]);
});

test('dependencies — не словарь: пропускается без падения', () => {
	expect(
		found({
			'pnpm-workspace.yaml': WS,
			'packages/a/package.json':
				'{ "name": "a", "dependencies": ["catalog:"], "devDependencies": "x" }',
		}),
	).toStrictEqual([]);
});

test('группа канона не включена: её пакеты не канон, пакеты включённой — канон', () => {
	const only = canonWith(['catalog-source'], { dev: { typescript: '7.0.2', oxlint: '1.83.0' } });
	const out = found(
		{
			'pnpm-workspace.yaml': `${WS_DEV}  legacy:\n    react: 18.0.0\n    typescript: 5.0.0\ncatalog:\n  react: 18.0.0\n`,
			'packages/a/package.json': pkg('"react": "catalog:libs", "react-dom": "catalog:"'),
			'packages/b/package.json': pkg('"react": "catalog:"'),
		},
		[],
		only,
	);
	expect(out.map((f) => f.target)).toStrictEqual(['catalogs.legacy.typescript']);
});

test('имя в двух группах канона: обе ссылки годятся, сообщения называют обе', () => {
	const c = canonWith(['catalog-source'], {
		dev: { typescript: '7.0.2' },
		libs: { typescript: '7.0.2' },
	});
	const ws = `${HEAD}catalogs:\n  dev:\n    typescript: 7.0.2\n  libs:\n    typescript: 7.0.2\n  legacy:\n    typescript: 5.0.0\n`;
	expect(
		found(
			{
				'pnpm-workspace.yaml': ws,
				'packages/a/package.json': pkg('"typescript": "catalog:"'),
				'packages/b/package.json': pkg('"typescript": "catalog:libs"'),
			},
			[],
			c,
		).map((f) => f.message),
	).toStrictEqual([
		'typescript is declared as "catalog:" instead of "catalog:dev" or "catalog:libs"',
		'typescript 5.0.0 is also an entry of catalog "legacy": the canon keeps it in "dev" or "libs"',
	]);
});

test('группа канона default: catalog:, catalog:default и ключ catalog — не находки', () => {
	const c = canonWith(['catalog-source'], { default: { typescript: '7.0.2' } });
	expect(
		found(
			{
				'pnpm-workspace.yaml': `${HEAD}catalog:\n  typescript: 7.0.2\n`,
				'packages/a/package.json': pkg('"typescript": "catalog:"'),
				'packages/b/package.json': pkg('"typescript": "catalog:default"'),
			},
			[],
			c,
		),
	).toStrictEqual([]);
});

test('запись без значения не находка; каталог под ссылкой YAML — находка', () => {
	expect(
		found({
			'pnpm-workspace.yaml': `${WS_DEV}  legacy:\n    typescript:\n    oxlint: 1.0.0\n`,
		}).map((f) => f.target),
	).toStrictEqual(['catalogs.legacy.oxlint']);
	expect(
		found({
			'pnpm-workspace.yaml': `${HEAD}catalogs:\n  dev: &d\n    typescript: 7.0.2\n  legacy: *d\n`,
		}).map((f) => f.target),
	).toStrictEqual(['catalogs.legacy.typescript']);
});

test('запись списком — находка со списком в сообщении', () => {
	expect(
		found({ 'pnpm-workspace.yaml': `${WS_DEV}  legacy:\n    typescript: [7]\n` }).map(
			(f) => f.message,
		),
	).toStrictEqual([
		'typescript [7] is also an entry of catalog "legacy": the canon keeps it in "dev"',
	]);
});

test.each([
	[
		'ссылка на несуществующий якорь',
		`${HEAD}catalogs:\n  dev:\n    typescript: 7.0.2\n  legacy: *x\n`,
	],
	['catalogs списком', `${HEAD}catalogs:\n  - typescript\n`],
	['catalog числом', `${HEAD}catalog: 5\n`],
	['верх файла списком', '- packages\n'],
	['запись со ссылкой на несуществующий якорь', `${WS_DEV}  legacy:\n    typescript: *x\n`],
])('сломанный каталог (%s): без падения, ссылки в package.json на месте', (_, ws) => {
	expect(
		found({ 'pnpm-workspace.yaml': ws, 'packages/a/package.json': pkg('"typescript": "catalog:"') })
			.filter((f) => f.target.startsWith('packages/'))
			.map((f) => f.target),
	).toStrictEqual(['packages/a/package.json:typescript']);
});

test('нет pnpm-workspace.yaml — находок нет, файл не разобрался — unreadable-file и ссылки', () => {
	const files = { 'package.json': pkg('"typescript": "catalog:"') };
	expect(found({ ...files, 'pnpm-workspace.yaml': null })).toStrictEqual([]);
	expect(
		found({ ...files, 'pnpm-workspace.yaml': 'a: [\n' }).map((f) => [f.code, f.target]),
	).toStrictEqual([
		['unreadable-file', 'pnpm-workspace.yaml'],
		['catalog-source', 'package.json:typescript'],
	]);
});

test('пара другого мажора — отчёт: sync ничего не пишет', () => {
	const c = canonWith(['catalog-source']);
	const dir = repoDir({
		...catalogRefsFiles(c),
		'pnpm-workspace.yaml': `${WS}  legacy:\n    typescript: 5.0.0\n`,
		'packages/a/package.json': pkg('"typescript": "catalog:legacy"'),
	});
	expect(syncRepo(dir, c, []).applied).toStrictEqual([]);
});

const FILES = {
	'pnpm-workspace.yaml':
		'packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    typescript: 7.0.1\n    oxlint: 1.83.0\n  libs:\n    react: 19.2.7\n  legacy:\n    typescript: 5.9.3\n',
	'packages/a/package.json': pkg('"typescript": "catalog:legacy"'),
};
const BOTH = canonWith(['catalog-source', 'inline-version']);
const summary = (exceptions: Exception[], files = FILES) =>
	check(testRepo(BOTH, files), BOTH, exceptions).map((f) => [
		f.code,
		f.target,
		f.suppressedBy?.reason,
	]);

test('одно исключение чужого каталога держит ссылку и запись, дрейф записи канона открыт', () => {
	expect(summary([{ catalog: 'legacy', name: 'typescript', reason: 'r' }])).toStrictEqual([
		['catalog-drift', 'catalogs.dev.typescript', undefined],
		['catalog-source', 'packages/a/package.json:typescript', 'r'],
		['catalog-source', 'catalogs.legacy.typescript', 'r'],
	]);
});

test('с rule: catalog-source держит те же находки, а inline-version того же пакета открыта', () => {
	const files = { ...FILES, 'packages/b/package.json': pkg('"typescript": "5.0.0"') };
	const e = (rule?: 'catalog-source') => [
		{ catalog: 'legacy', name: 'typescript', reason: 'r', ...(rule && { rule }) },
	];
	expect(summary(e('catalog-source'), files)).toStrictEqual([
		['catalog-drift', 'catalogs.dev.typescript', undefined],
		['inline-version', 'packages/b/package.json:typescript', undefined],
		['catalog-source', 'packages/a/package.json:typescript', 'r'],
		['catalog-source', 'catalogs.legacy.typescript', 'r'],
	]);
	expect(summary(e(), files)[1]).toStrictEqual([
		'inline-version',
		'packages/b/package.json:typescript',
		'r',
	]);
});

test('исключение записи канона держит дрейф и не держит ни одной находки catalog-source', () => {
	const out = summary([{ catalog: 'dev', name: 'typescript', reason: 'r' }]);
	expect(out).toStrictEqual([
		['catalog-drift', 'catalogs.dev.typescript', 'r'],
		['catalog-source', 'packages/a/package.json:typescript', undefined],
		['catalog-source', 'catalogs.legacy.typescript', undefined],
	]);
});

test('ссылка и запись убраны — исключение чужого каталога даёт stale-exception', () => {
	const files = {
		'pnpm-workspace.yaml': FILES['pnpm-workspace.yaml'].replace(
			'  legacy:\n    typescript: 5.9.3\n',
			'',
		),
		'packages/a/package.json': pkg('"typescript": "catalog:dev"'),
	};
	expect(
		summary([{ catalog: 'legacy', name: 'typescript', reason: 'r' }], files).filter(
			([code]) => code !== 'catalog-drift',
		),
	).toStrictEqual([['stale-exception', 'catalogs.legacy.typescript', undefined]]);
});

test('ссылка на другую группу канона — находка', () => {
	expect(
		found({ 'pnpm-workspace.yaml': WS, 'package.json': pkg('"typescript": "catalog:libs"') }).map(
			(f) => f.target,
		),
	).toStrictEqual(['package.json:typescript']);
});
