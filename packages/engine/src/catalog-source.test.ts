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

// Findings without the drift of canon entries: the rule looks only for foreign sources.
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

test('a bare catalog: and a foreign catalog: a finding per reference, addressed to the foreign catalog', () => {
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

test('catalog:default: a finding with catalog default, the message shows the reference as written', () => {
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
	['the catalog key', 'catalog:\n  typescript: 7.1.0-beta\n', 'default', ['catalog']],
	[
		'catalogs.default',
		'  default:\n    typescript: 7.1.0-beta\n',
		'default',
		['catalogs', 'default'],
	],
	['another catalog', '  legacy:\n    typescript: 7.1.0-beta\n', 'legacy', ['catalogs', 'legacy']],
	[
		'another canon group',
		'  libs:\n    react: 19.2.7\n    typescript: 7.1.0-beta\n',
		'libs',
		['catalogs', 'libs'],
	],
])(
	'the same entry in a foreign catalog (%s): a finding that deletes the entry',
	(_, tail, catalog, at) => {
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
	},
);

test.each([
	['catalog:dev', '"typescript": "catalog:dev"'],
	['spaces around the name', '"typescript": "catalog:  dev "'],
	['workspace:*', '"typescript": "workspace:*"'],
	['a direct version is inline-version', '"typescript": "5.9.3"'],
	['an npm alias', '"typescript": "npm:typescript@5"'],
	['a number instead of a version', '"typescript": 5'],
	['null instead of a version', '"typescript": null'],
	['the name constructor', '"constructor": "catalog:"'],
])('not a finding: %s', (_, deps) => {
	expect(found({ 'pnpm-workspace.yaml': WS, 'packages/a/package.json': pkg(deps) })).toStrictEqual(
		[],
	);
});

test.each(['peerDependencies', 'optionalDependencies'])('%s is read', (section) => {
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

test('dependencies that are not a map are skipped without a crash', () => {
	expect(
		found({
			'pnpm-workspace.yaml': WS,
			'packages/a/package.json':
				'{ "name": "a", "dependencies": ["catalog:"], "devDependencies": "x" }',
		}),
	).toStrictEqual([]);
});

test('a canon group that is off: its packages are not canon, those of an enabled group are', () => {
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

test('a name in two canon groups: both references fit, the messages name both', () => {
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

test('canon group default: catalog:, catalog:default and the catalog key are not findings', () => {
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

test('an entry with no value is not a finding; a catalog behind a YAML alias is one', () => {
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

test('an entry that is a list: a finding with the list in its message', () => {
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
		'a reference to a missing anchor',
		`${HEAD}catalogs:\n  dev:\n    typescript: 7.0.2\n  legacy: *x\n`,
	],
	['catalogs as a list', `${HEAD}catalogs:\n  - typescript\n`],
	['catalog as a number', `${HEAD}catalog: 5\n`],
	['the top of the file as a list', '- packages\n'],
	['an entry referring to a missing anchor', `${WS_DEV}  legacy:\n    typescript: *x\n`],
])('a broken catalog (%s): no crash, the package.json references stay', (_, ws) => {
	expect(
		found({ 'pnpm-workspace.yaml': ws, 'packages/a/package.json': pkg('"typescript": "catalog:"') })
			.filter((f) => f.target.startsWith('packages/'))
			.map((f) => f.target),
	).toStrictEqual(['packages/a/package.json:typescript']);
});

test('no pnpm-workspace.yaml: no findings; a file that does not parse: unreadable-file and the references', () => {
	const files = { 'package.json': pkg('"typescript": "catalog:"') };
	expect(found({ ...files, 'pnpm-workspace.yaml': null })).toStrictEqual([]);
	expect(
		found({ ...files, 'pnpm-workspace.yaml': 'a: [\n' }).map((f) => [f.code, f.target]),
	).toStrictEqual([
		['unreadable-file', 'pnpm-workspace.yaml'],
		['catalog-source', 'package.json:typescript'],
	]);
});

test('a pair on another major is reported only: sync writes nothing', () => {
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

test('one exception on a foreign catalog holds the reference and the entry, canon entry drift stays open', () => {
	expect(summary([{ catalog: 'legacy', name: 'typescript', reason: 'r' }])).toStrictEqual([
		['catalog-drift', 'catalogs.dev.typescript', undefined],
		['catalog-source', 'packages/a/package.json:typescript', 'r'],
		['catalog-source', 'catalogs.legacy.typescript', 'r'],
	]);
});

test('with rule: catalog-source it holds the same findings, inline-version of the package stays open', () => {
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

test('an exception on a canon entry holds its drift and none of the catalog-source findings', () => {
	const out = summary([{ catalog: 'dev', name: 'typescript', reason: 'r' }]);
	expect(out).toStrictEqual([
		['catalog-drift', 'catalogs.dev.typescript', 'r'],
		['catalog-source', 'packages/a/package.json:typescript', undefined],
		['catalog-source', 'catalogs.legacy.typescript', undefined],
	]);
});

test('reference and entry removed: the exception on the foreign catalog gives stale-exception', () => {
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

test('a reference to another canon group is a finding', () => {
	expect(
		found({ 'pnpm-workspace.yaml': WS, 'package.json': pkg('"typescript": "catalog:libs"') }).map(
			(f) => f.target,
		),
	).toStrictEqual(['package.json:typescript']);
});
