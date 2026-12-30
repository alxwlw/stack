import { expect, test } from 'bun:test';

import type { Canon } from './canon.ts';
import { check } from './check.ts';
import type { Exception } from './exceptions.ts';
import type { RuleName } from './rule-settings.ts';
import { testCanon, testRepo } from './testkit.ts';
import { rulesOnly, TEST_SETTINGS } from './testkit-sources.ts';

const CATALOGS: Canon['catalogs'] = {
	dev: { typescript: '7.0.2', oxlint: '1.83.0' },
	libs: { react: '19.2.7' },
};

const canonWith = (...names: RuleName[]) =>
	testCanon({ catalogs: CATALOGS, settings: { ...TEST_SETTINGS, rules: rulesOnly(...names) } });

const CANON = canonWith('catalog-source');

// Findings without canon entry drift: the rule looks for foreign sources only.
const found = (
	files: Record<string, string | null>,
	exceptions: Exception[] = [],
	c: Canon = CANON,
) =>
	check(testRepo(c, files), c, exceptions).filter(
		(f) => f.code !== 'catalog-missing' && f.code !== 'catalog-drift',
	);

const BASE =
	'packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    typescript: 7.0.2\n    oxlint: 1.83.0\n  libs:\n    react: 19.2.7\n';
// The canon entries and the overrides section; text is its lines indented by two spaces.
const ws = (text: string) => `${BASE}\noverrides:\n${text}`;
const root = (body: string) => `{ "name": "r", ${body} }`;
const dev = (spec: string, section = 'devDependencies') =>
	root(`"${section}": { "typescript": "${spec}" }`);

test.each([
	[
		'pnpm-workspace.yaml',
		{ 'pnpm-workspace.yaml': ws('  typescript: 7.1.0-beta\n') },
		'pnpm-workspace.yaml:overrides.typescript',
	],
	[
		'package.json',
		{
			'pnpm-workspace.yaml': ws(''),
			'package.json': '{ "name": "r", "pnpm": { "overrides": { "typescript": "7.1.0-beta" } } }',
		},
		'package.json:pnpm.overrides.typescript',
	],
])(
	'overrides in %s bypassing the canon catalog is a finding with the file address',
	(file, files, target) => {
		expect(found(files)).toStrictEqual([
			{
				code: 'catalog-source',
				target,
				message: 'overrides set typescript to "7.1.0-beta" instead of "catalog:dev"',
				file,
			},
		]);
	},
);

test.each([
	['catalog:dev', '  typescript: catalog:dev\n'],
	['spaces inside quotes', '  typescript: "catalog: dev "\n'],
	['the canon version', '  typescript: 7.0.2\n'],
	['an empty entry', '  typescript:\n'],
	['a package not in the canon', '  lodash: 1.0.0\n  constructor: 1\n'],
	[
		'keys with a parent and a version',
		"  tool>typescript: 1.0.0\n  typescript>tool: 1.0.0\n  typescript@5: 1.0.0\n  'tool>typescript:peer': 1.0.0\n",
	],
])('overrides is acceptable or not read: %s, no findings', (_, text) => {
	expect(found({ 'pnpm-workspace.yaml': ws(text) })).toStrictEqual([]);
});

test.each([
	['catalog:', '  typescript: "catalog:"\n', 'catalog:'],
	['another catalog', '  typescript: catalog:legacy\n', 'catalog:legacy'],
	['a range', '  typescript: ^7.0.2\n', '^7.0.2'],
	['a YAML number', '  typescript: 7.1\n', '7.1'],
	['a minus', '  typescript: "-"\n', '-'],
	['an npm alias', '  typescript: npm:typescript@7.0.2\n', 'npm:typescript@7.0.2'],
])('overrides is not acceptable: %s, a finding', (_, text, shown) => {
	expect(found({ 'pnpm-workspace.yaml': ws(text) }).map((f) => f.message)).toStrictEqual([
		`overrides set typescript to "${shown}" instead of "catalog:dev"`,
	]);
});

test.each([
	['devDependencies', 'catalog:dev'],
	['dependencies', 'catalog:dev'],
	['devDependencies', '7.0.2'],
])('$typescript is acceptable with root %s %s', (section, spec) => {
	expect(
		found({
			'pnpm-workspace.yaml': ws('  typescript: $typescript\n'),
			'package.json': dev(spec, section),
		}),
	).toStrictEqual([]);
});

test('$typescript: a foreign source in the root, no dependency, another name', () => {
	const files = (rootJson: string) => ({
		'pnpm-workspace.yaml': ws('  typescript: $typescript\n'),
		'package.json': rootJson,
	});
	expect(found(files(root('"name": "r"'))).map((f) => f.message)).toStrictEqual([
		'overrides set typescript to "$typescript" instead of "catalog:dev"',
	]);
	expect(
		found(files(dev('catalog:legacy'))).map((f) => [f.code, f.target, f.message]),
	).toStrictEqual([
		[
			'catalog-source',
			'package.json:typescript',
			'typescript is declared as "catalog:legacy" instead of "catalog:dev"',
		],
		[
			'catalog-source',
			'pnpm-workspace.yaml:overrides.typescript',
			'overrides set typescript to "$typescript" ("catalog:legacy" in package.json) instead of "catalog:dev"',
		],
	]);
	const other = found({
		'pnpm-workspace.yaml': ws('  typescript: $oxlint\n'),
		'package.json': root('"devDependencies": { "oxlint": "catalog:dev" }'),
	});
	expect(other.map((f) => f.message)).toStrictEqual([
		'overrides set typescript to "$oxlint" instead of "catalog:dev"',
	]);
});

test('a nested package.json and the top-level overrides key of the root are not read', () => {
	expect(
		found({
			'pnpm-workspace.yaml': ws(''),
			'packages/a/package.json':
				'{ "name": "a", "pnpm": { "overrides": { "typescript": "5.0.0" } } }',
			'package.json': root('"overrides": { "typescript": "5.0.0" }'),
		}),
	).toStrictEqual([]);
});

test.each([
	['as a list', 'overrides:\n  - typescript\n'],
	['as a number', 'overrides: 5\n'],
	['without a value', 'overrides:\n'],
	['an alias without an anchor', 'overrides: *x\n'],
])('overrides %s: no crash and no findings', (_, tail) => {
	expect(found({ 'pnpm-workspace.yaml': `${BASE}\n${tail}` })).toStrictEqual([]);
	expect(
		found({
			'pnpm-workspace.yaml': ws(''),
			'package.json': root('"pnpm": "x"'),
		}),
	).toStrictEqual([]);
});

test('overrides behind an alias to an anchor are read', () => {
	const text = `${BASE}\nx: &o\n  typescript: 7.1.0\noverrides: *o\n`;
	expect(found({ 'pnpm-workspace.yaml': text }).map((f) => f.target)).toStrictEqual([
		'pnpm-workspace.yaml:overrides.typescript',
	]);
});

test('without pnpm-workspace.yaml pnpm.overrides is not read; with an unparsable file it is', () => {
	const pkg = '{ "name": "r", "pnpm": { "overrides": { "typescript": "7.1.0-beta" } } }';
	expect(found({ 'pnpm-workspace.yaml': null, 'package.json': pkg })).toStrictEqual([]);
	const out = found({ 'pnpm-workspace.yaml': 'packages: [\n', 'package.json': pkg });
	expect(out.map((f) => f.code)).toStrictEqual(['unreadable-file', 'catalog-source']);
});

test('both entries at once: pnpm-workspace.yaml first, then package.json', () => {
	expect(
		found({
			'pnpm-workspace.yaml': ws('  typescript: 7.1.0-beta\n'),
			'package.json': '{ "name": "r", "pnpm": { "overrides": { "oxlint": "1.0.0" } } }',
		}).map((f) => f.target),
	).toStrictEqual([
		'pnpm-workspace.yaml:overrides.typescript',
		'package.json:pnpm.overrides.oxlint',
	]);
});

// Exceptions: a canon with release-age, the minimumReleaseAge key below the canon, the dev entry behind.
const AGE = canonWith('catalog-source', 'release-age');
const AGE_FILES = {
	'pnpm-workspace.yaml': `packages:\n  - packages/*\n\nminimumReleaseAge: 60\n\ncatalogs:\n  dev:\n    typescript: 7.0.1\n    oxlint: 1.83.0\n  legacy:\n    typescript: 5.9.3\n\noverrides:\n  typescript: 7.1.0-beta\n`,
	'package.json':
		'{ "name": "r", "devDependencies": { "typescript": "catalog:legacy" }, "pnpm": { "overrides": { "oxlint": "1.0.0" } } }',
};
const summary = (exceptions: Exception[]) =>
	check(testRepo(AGE, AGE_FILES), AGE, exceptions)
		.filter((f) => f.code !== 'catalog-missing')
		.map((f) => [f.code, f.target, f.suppressedBy?.reason] as const);

test('an exception on pnpm-workspace.yaml with rule holds overrides, release-age stays open', () => {
	const open = summary([]);
	expect(open.map(([code, target]) => `${code} ${target}`)).toStrictEqual([
		'catalog-drift catalogs.dev.typescript',
		'release-age pnpm-workspace.yaml:minimumReleaseAge',
		'catalog-source package.json:typescript',
		'catalog-source catalogs.legacy.typescript',
		'catalog-source pnpm-workspace.yaml:overrides.typescript',
		'catalog-source package.json:pnpm.overrides.oxlint',
	]);
	const narrow = summary([{ file: 'pnpm-workspace.yaml', rule: 'catalog-source', reason: 'r' }]);
	expect(narrow.filter(([, , reason]) => reason !== undefined)).toStrictEqual([
		['catalog-source', 'pnpm-workspace.yaml:overrides.typescript', 'r'],
	]);
	const wide = summary([{ file: 'pnpm-workspace.yaml', reason: 'r' }]);
	expect(
		wide.filter(([, , reason]) => reason !== undefined).map(([c, t]) => `${c} ${t}`),
	).toStrictEqual([
		'release-age pnpm-workspace.yaml:minimumReleaseAge',
		'catalog-source pnpm-workspace.yaml:overrides.typescript',
	]);
});

test('an exception on package.json with rule holds only the pnpm.overrides entry', () => {
	const held = summary([{ file: 'package.json', rule: 'catalog-source', reason: 'r' }]);
	expect(held.filter(([, , reason]) => reason !== undefined)).toStrictEqual([
		['catalog-source', 'package.json:pnpm.overrides.oxlint', 'r'],
	]);
});

test('an exception of another catalog does not hold the overrides entry', () => {
	const held = summary([{ catalog: 'legacy', name: 'typescript', reason: 'r' }]);
	expect(held.filter(([, , reason]) => reason !== undefined)).toStrictEqual([
		['catalog-source', 'package.json:typescript', 'r'],
		['catalog-source', 'catalogs.legacy.typescript', 'r'],
	]);
});

test('the overrides entry is removed: the exception gives stale-exception', () => {
	const files = { 'pnpm-workspace.yaml': ws(''), 'package.json': root('"name": "r"') };
	const e: Exception = { file: 'pnpm-workspace.yaml', rule: 'catalog-source', reason: 'r' };
	const out = check(testRepo(CANON, files), CANON, [e]).filter(
		(f) => f.code !== 'catalog-missing' && f.code !== 'catalog-drift',
	);
	expect(out.map((f) => f.code)).toStrictEqual(['stale-exception']);
});

test('pnpm.overrides: an entry without a value (null) gives no findings and no crash', () => {
	expect(
		found({
			'pnpm-workspace.yaml': ws(''),
			'package.json': '{ "name": "r", "pnpm": { "overrides": { "typescript": null } } }',
		}),
	).toStrictEqual([]);
});

test('workspace: in overrides and in the root under $<name> is not a finding', () => {
	expect(found({ 'pnpm-workspace.yaml': ws('  oxlint: workspace:*\n') })).toStrictEqual([]);
	expect(
		found({
			'pnpm-workspace.yaml': ws('  oxlint: $oxlint\n'),
			'package.json': root('"devDependencies": { "oxlint": "workspace:*" }'),
		}),
	).toStrictEqual([]);
});

test('$<name> reads optionalDependencies first, then dependencies, then devDependencies', () => {
	const files = (rootJson: string) => ({
		'pnpm-workspace.yaml': ws('  typescript: $typescript\n'),
		'package.json': rootJson,
	});
	expect(
		found(files(root('"optionalDependencies": { "typescript": "catalog:dev" }'))),
	).toStrictEqual([]);
	const out = found(
		files(
			root(
				'"optionalDependencies": { "typescript": "catalog:legacy" }, "devDependencies": { "typescript": "catalog:dev" }',
			),
		),
	);
	expect(out.map((f) => f.message)).toStrictEqual([
		'typescript is declared as "catalog:legacy" instead of "catalog:dev"',
		'overrides set typescript to "$typescript" ("catalog:legacy" in package.json) instead of "catalog:dev"',
	]);
	expect(
		found(
			files(
				root(
					'"optionalDependencies": { "typescript": "catalog:dev" }, "dependencies": { "typescript": "7.0.2-x" }',
				),
			),
		),
	).toStrictEqual([]);
	expect(
		found(
			files(
				root(
					'"dependencies": { "typescript": "catalog:dev" }, "devDependencies": { "typescript": "7.0.2-x" }',
				),
			),
		),
	).toStrictEqual([]);
});

test('overrides pointing to another canon group is a finding', () => {
	expect(
		found({ 'pnpm-workspace.yaml': ws('  typescript: catalog:libs\n') }).map((f) => f.target),
	).toStrictEqual(['pnpm-workspace.yaml:overrides.typescript']);
});

test('$<another name> with a canonical root is a finding', () => {
	const out = found({
		'pnpm-workspace.yaml': ws('  typescript: $oxlint\n'),
		'package.json': root(
			'"devDependencies": { "typescript": "catalog:dev", "oxlint": "catalog:dev" }',
		),
	});
	expect(out.map((f) => f.target)).toStrictEqual(['pnpm-workspace.yaml:overrides.typescript']);
});

test('null instead of maps in the root package.json gives no findings and no crash', () => {
	for (const body of ['"dependencies": null', '"pnpm": null', '"pnpm": { "overrides": null }']) {
		expect(found({ 'pnpm-workspace.yaml': ws(''), 'package.json': root(body) })).toStrictEqual([]);
	}
	expect(
		found({
			'pnpm-workspace.yaml': ws('  typescript: $typescript\n'),
			'package.json': root(
				'"dependencies": null, "devDependencies": { "typescript": "catalog:dev" }',
			),
		}),
	).toStrictEqual([]);
});

test('a self-referencing value node does not crash', () => {
	expect(found({ 'pnpm-workspace.yaml': ws('  typescript: &a [*a]\n') })).toStrictEqual([]);
});
