import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import type { Canon } from './canon.ts';
import { planCatalogs } from './catalogs.ts';
import { check, plan, syncRepo } from './check.ts';
import type { Exception } from './exceptions.ts';
import { loadRepo } from './repo.ts';
import { catalogRefsFiles, planRepo, repoDir, testCanon, testRepo } from './testkit.ts';

const canon = testCanon({ catalogs: { dev: { oxlint: '1.83.0', typescript: '7.0.2' } } });
const withCatalogs = (catalogs: Canon['catalogs']): Canon => ({ ...canon, catalogs });

// Catalog drift of a repository whose pnpm-workspace.yaml is ws (null: no file).
const catalogDrift = (ws: string | null, c: Canon = canon) =>
	plan(testRepo(c, { 'pnpm-workspace.yaml': ws }), c).filter(
		(f) => f.code === 'catalog-drift' || f.code === 'catalog-missing',
	);

// A catalog on disk: pnpm-workspace.yaml and references to every entry of canon c.
const wsDir = (ws: string, c: Canon = canon) =>
	repoDir({ 'pnpm-workspace.yaml': ws, ...catalogRefsFiles(c) });

// Apply the plan, as `stack sync` does; returns applied of syncRepo, to pin the fix lines.
function sync(repo: string, c: Canon = canon) {
	return syncRepo(repo, c, []).applied;
}

const WS_WITH_COMMENT = `packages:
  - packages/*

catalogs:
  # tool versions come from the canon — é
  dev:
    oxlint: 1.74.0
  product:
    lodash: 4.17.21
minimumReleaseAge: 1440
`;

test('sets the dev versions and keeps comments and foreign catalogs', () => {
	const repo = wsDir(WS_WITH_COMMENT);
	sync(repo);
	const out = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8');
	expect(out).toContain('# tool versions come from the canon — é');
	expect(out).toContain('oxlint: 1.83.0');
	expect(out).toContain('typescript: 7.0.2');
	expect(out).toContain('lodash: 4.17.21');
});

test('pins the fix lines: dev.oxlint is an update, dev.typescript a new entry', () => {
	const applied = sync(wsDir(WS_WITH_COMMENT));
	expect(applied.map((d) => [d.code, d.fix])).toEqual([
		['catalog-drift', 'catalog dev.oxlint: 1.74.0 → 1.83.0'],
		['catalog-missing', 'catalog dev.typescript: — → 7.0.2'],
	]);
});

// Outside catalogs sync does not wrap long lines. yaml defaults lineWidth to 80: without lineWidth: 0
// a long git-URL override got a `\` wrap, and a long plain scalar moved to a second line.
const LONG_URL = `"git+https://github.com/example/some-long-fork-name.git#${'a'.repeat(40)}"`;
const WS_WITH_LONG_LINES = `${WS_WITH_COMMENT}
overrides:
  "pkg>dep": ${LONG_URL}
  # a long plain scalar — é
  plain: some very long plain scalar value that goes well past the eighty column limit of yaml
`;
const fromOverrides = (s: string) => s.slice(s.indexOf('\noverrides:'));

test('sync does not wrap long lines outside catalogs', () => {
	const repo = wsDir(WS_WITH_LONG_LINES);
	sync(repo);
	const out = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8');
	expect(out).toContain('typescript: 7.0.2');
	expect(fromOverrides(out)).toBe(fromOverrides(WS_WITH_LONG_LINES));
});

test('a repeated sync: empty plan, the file is the same byte for byte', () => {
	const repo = wsDir(WS_WITH_LONG_LINES);
	sync(repo);
	const once = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8');
	expect(sync(repo)).toEqual([]);
	expect(readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8')).toBe(once);
});

// A scoped name (`@foo/bar`) isn't a plain-scalar-safe YAML key, so the `yaml` package
// quotes it either way — but its default is double quotes, and oxfmt (canon .oxfmtrc.jsonc,
// singleQuote:true) then reformats it right back, painting a workspace file `sync` just wrote.
// Mutation: dropping `{ singleQuote: true }` from doc.toString() in renderChanges (apply.ts) turns
// this red.
test('a new scoped catalog entry is written in single quotes (singleQuote: true)', () => {
	const c = withCatalogs({ dev: { '@scope/pkg': '2.0.0' } });
	const repo = wsDir('packages:\n  - packages/*\n', c);
	sync(repo, c);
	const out = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8');
	expect(out).toContain("'@scope/pkg': 2.0.0");
	expect(out).not.toContain('"@scope/pkg"');
});

test('creates the catalogs node when there was none', () => {
	const repo = wsDir('packages:\n  - packages/*\n');
	sync(repo);
	expect(readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8')).toContain('dev:');
});

test('the plan covers every canon group, not only dev', () => {
	const c = withCatalogs({ dev: { oxlint: '1.83.0' }, libs: { react: '19.2.7' } });
	const repo = wsDir('packages:\n  - packages/*\nminimumReleaseAge: 1440\n', c);
	const applied = sync(repo, c);
	expect(applied.map((d) => d.fix)).toEqual([
		'catalog dev.oxlint: — → 1.83.0',
		'catalog libs.react: — → 19.2.7',
	]);
	expect(readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8')).toContain('react: 19.2.7');
});

test('sync is idempotent: the plan is empty after it is applied', () => {
	const repo = wsDir('packages:\n  - packages/*\n');
	sync(repo);
	expect(planRepo(repo, canon)).toEqual([]);
});

test('the plan flags an outdated version and a missing entry', () => {
	const ws = 'packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    oxlint: 1.74.0\n';
	expect(catalogDrift(ws).map((f) => f.code)).toEqual(['catalog-drift', 'catalog-missing']);
	const repo = wsDir(ws);
	sync(repo);
	expect(planRepo(repo, canon)).toEqual([]);
});

test('a finding about a catalog entry carries the exception subject: catalog+name of its own entry', () => {
	const ws =
		'packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    oxlint: 1.74.0\n    typescript: 7.0.1\n';
	expect(catalogDrift(ws)).toMatchObject([
		{ code: 'catalog-drift', catalog: 'dev', name: 'oxlint' },
		{ code: 'catalog-drift', catalog: 'dev', name: 'typescript' },
	]);
});

test('a catalog entry broken into a YAML mapping does not turn into "[object Object]"', () => {
	const typescript = catalogDrift(
		'packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    typescript:\n      pinned: true\n',
	).find((f) => f.target === 'catalogs.dev.typescript');
	expect(typescript?.code).toBe('catalog-drift');
	expect(typescript?.message).toContain('"pinned":true');
	expect(typescript?.message).not.toContain('[object Object]');
});

test('an unquoted number in YAML (typescript: 7) is not drift from the canon string "7"', () => {
	expect(
		catalogDrift(
			'packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    typescript: 7\n',
			withCatalogs({ dev: { typescript: '7' } }),
		),
	).toEqual([]);
});

test('a repository without pnpm-workspace.yaml is not checked', () => {
	expect(catalogDrift(null)).toEqual([]);
});

// A canon of two groups and a repository with only the references the test gives.
const both = withCatalogs({
	dev: { oxlint: '1.83.0', typescript: '7.0.2' },
	libs: { react: '19.2.7' },
});
const HEAD = 'packages:\n  - packages/*\n';
const dev = (...rows: string[]) =>
	`${HEAD}catalogs:\n  dev:\n${rows.map((r) => `    ${r}\n`).join('')}`;
const deps = (refs: Record<string, string>, section = 'devDependencies') =>
	JSON.stringify({ [section]: refs });
const drift = (files: Record<string, string>) =>
	planCatalogs(testRepo(both, { 'packages/catalog-refs/package.json': null, ...files }), both, []);
const brief = (files: Record<string, string>) => drift(files).map((d) => `${d.code} ${d.target}`);

test('a needed entry: absent is catalog-missing, another version is catalog-drift', () => {
	const refs = { oxlint: 'catalog:dev', typescript: 'catalog:dev', react: 'catalog:libs' };
	const files = {
		'pnpm-workspace.yaml': dev('oxlint: 1.80.0', 'typescript: 7.0.2'),
		'packages/a/package.json': deps(refs),
	};
	expect(brief(files)).toStrictEqual([
		'catalog-drift catalogs.dev.oxlint',
		'catalog-missing catalogs.libs.react',
	]);
});

test('an entry neither referenced nor present: no findings', () => {
	expect(brief({ 'pnpm-workspace.yaml': HEAD })).toStrictEqual([]);
	expect(brief({ 'pnpm-workspace.yaml': dev('oxlint:') })).toStrictEqual([]);
});

test.each(['1.83.0', '1.80.0'])(
	'entry present (%s), no references: catalog-unused at any version, sync deletes it',
	(version) => {
		const text = dev(`oxlint: ${version}`, 'typescript: 7.0.2');
		const pkg = deps({ typescript: 'catalog:dev' });
		expect(drift({ 'pnpm-workspace.yaml': text, 'package.json': pkg })).toStrictEqual([
			{
				code: 'catalog-unused',
				target: 'catalogs.dev.oxlint',
				catalog: 'dev',
				name: 'oxlint',
				message: 'nothing takes oxlint from "catalog:dev"',
				fix: `catalog dev.oxlint: ${version} → —`,
				change: {
					kind: 'yaml-delete',
					file: 'pnpm-workspace.yaml',
					path: ['catalogs', 'dev', 'oxlint'],
				},
			},
		]);
		const repo = repoDir({ 'pnpm-workspace.yaml': text, 'package.json': pkg });
		sync(repo, both);
		expect(readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8')).toBe(
			`${dev('typescript: 7.0.2')}minimumReleaseAge: 1440\n`,
		);
	},
);

test.each([
	[
		'pnpm-workspace.yaml',
		{ 'pnpm-workspace.yaml': `${HEAD}overrides:\n  'a>oxlint@1': catalog:dev\n` },
	],
	[
		'package.json',
		{
			'pnpm-workspace.yaml': HEAD,
			'package.json': '{ "pnpm": { "overrides": { "oxlint": "catalog:dev" } } }',
		},
	],
])('a reference only in overrides (%s): the entry is needed', (_, files) => {
	expect(brief(files)).toStrictEqual(['catalog-missing catalogs.dev.oxlint']);
});

test.each(['dependencies', 'peerDependencies', 'optionalDependencies'])(
	'a reference only in %s: the entry is needed',
	(section) => {
		const pkg = deps({ oxlint: 'catalog:dev' }, section);
		expect(brief({ 'pnpm-workspace.yaml': HEAD, 'packages/a/package.json': pkg })).toStrictEqual([
			'catalog-missing catalogs.dev.oxlint',
		]);
	},
);

// The foreign entry is on another major: nobody moves such a reference, it stays on the foreign catalog.
test('a reference to the same package from a foreign catalog does not require the canon entry', () => {
	const text = `${dev('typescript: 7.0.2')}  legacy:\n    typescript: 5.9.3\n`;
	const pkg = deps({ typescript: 'catalog:legacy' });
	expect(brief({ 'pnpm-workspace.yaml': text, 'package.json': pkg })).toStrictEqual([
		'catalog-unused catalogs.dev.typescript',
	]);
});

test('a package in two canon groups: the entry of the referenced group is needed', () => {
	const c = withCatalogs({ dev: { react: '19.2.7' }, libs: { react: '19.2.7' } });
	const repo = testRepo(c, {
		'packages/catalog-refs/package.json': null,
		'pnpm-workspace.yaml': dev('react: 19.2.7'),
		'package.json': deps({ react: 'catalog:libs' }),
	});
	expect(planCatalogs(repo, c, []).map((d) => `${d.code} ${d.target}`)).toStrictEqual([
		'catalog-unused catalogs.dev.react',
		'catalog-missing catalogs.libs.react',
	]);
});

test('a version written as a string requires no entry', () => {
	const files = { 'pnpm-workspace.yaml': HEAD, 'package.json': deps({ oxlint: '1.83.0' }) };
	expect(brief(files)).toStrictEqual([]);
});

test("the repository's own entry in the dev catalog stays", () => {
	const text = dev('lodash: 4.17.21', 'oxlint: 1.83.0');
	const repo = repoDir({ 'pnpm-workspace.yaml': text });
	expect(sync(repo, both).map((d) => d.target)).toContain('catalogs.dev.oxlint');
	const out = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8');
	expect(out).toContain(dev('lodash: 4.17.21'));
	expect(out).not.toContain('oxlint');
});

test('package.json did not parse: no catalog-unused, catalog-drift stays', () => {
	const files = {
		'pnpm-workspace.yaml': dev('oxlint: 1.80.0', 'typescript: 7.0.1'),
		'package.json': deps({ oxlint: 'catalog:dev' }),
	};
	expect(brief({ ...files, 'packages/a/package.json': '{' })).toStrictEqual([
		'catalog-drift catalogs.dev.oxlint',
	]);
	expect(brief({ ...files, 'packages/a/package.json': '{}' })).toStrictEqual([
		'catalog-drift catalogs.dev.oxlint',
		'catalog-unused catalogs.dev.typescript',
	]);
});

test.each([
	['dev: *base', 'base: &base\n  oxlint: 1.83.0\ncatalogs:\n  dev: *base\n'],
	['dev: &base {…}', 'catalogs:\n  dev: &base { oxlint: 1.83.0 }\n  own: *base\n'],
	['dev: &base as a block', 'catalogs:\n  dev: &base\n    oxlint: 1.83.0\n  own: *base\n'],
	['catalogs: &all', 'catalogs: &all\n  dev:\n    oxlint: 1.83.0\nown: *all\n'],
	['catalogs: *all', 'own: &all\n  dev:\n    oxlint: 1.83.0\ncatalogs: *all\n'],
	['oxlint: &v 1.83.0', 'catalogs:\n  dev:\n    oxlint: &v 1.83.0\nown: *v\n'],
	['oxlint: *v', 'own: &v 1.83.0\ncatalogs:\n  dev:\n    oxlint: *v\n'],
	['&k oxlint: 1.83.0', 'catalogs:\n  dev:\n    &k oxlint: 1.83.0\nown: *k\n'],
	['oxlint: a map', 'catalogs:\n  dev:\n    oxlint:\n      pinned: true\n'],
	['oxlint: on two lines', 'catalogs:\n  dev:\n    oxlint: >\n      1.83.0\n'],
])('a catalog behind a YAML alias or an anchored entry: no catalog-unused (%s)', (_, text) => {
	expect(brief({ 'pnpm-workspace.yaml': HEAD + text })).toStrictEqual([]);
	const repo = repoDir({ 'pnpm-workspace.yaml': `${HEAD}minimumReleaseAge: 1440\n${text}` });
	sync(repo, both);
	expect(readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8')).toBe(
		`${HEAD}minimumReleaseAge: 1440\n${text}`,
	);
});

test('a second sync changes nothing', () => {
	const repo = repoDir({
		'pnpm-workspace.yaml': `${dev('oxlint: 1.80.0', 'typescript: 7.0.2')}  libs:\n    react: 19.2.7\n`,
		'package.json': deps({ oxlint: 'catalog:dev' }),
	});
	expect(
		sync(repo, both)
			.filter((d) => d.code.startsWith('catalog'))
			.map((d) => d.fix),
	).toEqual([
		'catalog dev.oxlint: 1.80.0 → 1.83.0',
		'catalog dev.typescript: 7.0.2 → —',
		'catalog libs.react: 19.2.7 → —',
	]);
	const once = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8');
	expect(once).toBe(`${dev('oxlint: 1.83.0')}minimumReleaseAge: 1440\n`);
	expect(sync(repo, both)).toEqual([]);
	expect(readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8')).toBe(once);
});

const AGE = 'minimumReleaseAge: 1440\n';
const NEEDS = { 'package.json': deps({ oxlint: 'catalog:dev' }) };
const readWs = (dir: string) => readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8');

test.each([
	[
		'catalogs:',
		'packages: [a]\ncatalogs:\n',
		'packages: [ a ]\ncatalogs:\n  dev:\n    oxlint: 1.83.0\n',
	],
	['dev:', 'catalogs:\n  dev:\n', 'catalogs:\n  dev:\n    oxlint: 1.83.0\n'],
	[
		'dev: # why',
		'catalogs:\n  dev: # why\n  own:\n    a: 1\n',
		'catalogs:\n  dev:\n    # why\n    oxlint: 1.83.0\n  own:\n    a: 1\n',
	],
	[
		'dev: &base',
		'catalogs:\n  dev: &base\n    oxlint: 1.80.0\nown: *base\n',
		'catalogs:\n  dev: &base\n    oxlint: 1.83.0\nown: *base\n',
	],
	[
		'oxlint: &v',
		'catalogs:\n  dev:\n    oxlint: &v 1.80.0\nown: *v\n',
		'catalogs:\n  dev:\n    oxlint: &v 1.83.0\nown: *v\n',
	],
	[
		'oxlint: *v',
		'v: &v 1.80.0\ncatalogs:\n  dev:\n    oxlint: *v\n',
		'v: &v 1.80.0\ncatalogs:\n  dev:\n    oxlint: 1.83.0\n',
	],
])('a needed entry is written, a second sync changes nothing (%s)', (_, before, after) => {
	const repo = repoDir({ 'pnpm-workspace.yaml': AGE + before, ...NEEDS });
	expect(sync(repo, both).map((d) => d.target)).toEqual(['catalogs.dev.oxlint']);
	expect(readWs(repo)).toBe(AGE + after);
	expect(sync(repo, both)).toEqual([]);
	expect(readWs(repo)).toBe(AGE + after);
});

test.each([
	['dev: *base', 'base: &base\n  oxlint: 1.83.0\ncatalogs:\n  dev: *base\n'],
	['catalogs: *all', 'all: &all\n  dev:\n    oxlint: 1.83.0\ncatalogs: *all\n'],
	['oxlint: *v', 'v: &v 1.83.0\ncatalogs:\n  dev:\n    oxlint: *v\n'],
])('the canon version behind a YAML alias: no findings, the file is unchanged (%s)', (_, text) => {
	const repo = repoDir({ 'pnpm-workspace.yaml': AGE + text, ...NEEDS });
	expect(check(loadRepo(repo, both), both, []).filter((f) => f.code.startsWith('catalog'))).toEqual(
		[],
	);
	expect(sync(repo, both)).toEqual([]);
	expect(readWs(repo)).toBe(AGE + text);
});

// Writing through an alias is impossible: the map lives elsewhere in the file. One finding, no change.
const OLD = { code: 'catalog-drift', message: '1.80.0 instead of 1.83.0' } as const;
const NONE = {
	code: 'catalog-missing',
	message: 'catalog entry missing: expected 1.83.0',
} as const;
test.each([
	['dev: *base', OLD, 'base: &base\n  oxlint: 1.80.0\ncatalogs:\n  dev: *base\n'],
	['catalogs: *all', OLD, 'all: &all\n  dev:\n    oxlint: 1.80.0\ncatalogs: *all\n'],
	['dev: *base', NONE, 'base: &base\n  other: 1.0.0\ncatalogs:\n  dev: *base\n'],
	['dev: *none', NONE, 'catalogs:\n  dev: *none\n'],
])(
	'a catalog behind a YAML alias (%s): %j without a change, sync writes nothing',
	(_, finding, text) => {
		const repo = repoDir({ 'pnpm-workspace.yaml': AGE + text, ...NEEDS });
		const found = (exceptions: Exception[]) =>
			check(loadRepo(repo, both), both, exceptions).filter((f) => f.code !== 'renovate-preset');
		const full = { ...finding, target: 'catalogs.dev.oxlint', catalog: 'dev', name: 'oxlint' };
		expect(found([])).toStrictEqual([full]);
		const e: Exception = { catalog: 'dev', name: 'oxlint', reason: 'r' };
		expect(found([e])).toStrictEqual([{ ...full, suppressedBy: e }]);
		expect(sync(repo, both)).toEqual([]);
		expect(readWs(repo)).toBe(AGE + text);
	},
);
