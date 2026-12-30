import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { checkRepo, syncRepo } from './check.ts';
import { type Exception, holdsItem, resolve, SUPPRESSIBLE } from './exceptions.ts';
import type { Finding, FindingCode } from './findings.ts';
import { catalogRefsFiles, repoDir, testCanon } from './testkit.ts';
import { TEST_SETTINGS } from './testkit-sources.ts';

const W = '.github/workflows/ci.yml';
const pin: Finding = { code: 'action-input-pin', target: W, file: W, message: 'm' };
const copy: Finding = { code: 'toolchain-pin', target: W, file: W, message: 'm' };
const narrow: Exception = { file: W, rule: 'action-input-pin', reason: 'keeping foundry' };

test('a narrowed exception holds the finding of its rule and not another one of the same file', () => {
	expect(resolve([copy, pin], [narrow])).toStrictEqual({
		findings: [copy, { ...pin, suppressedBy: narrow }],
		stale: [],
	});
});

test('an exception without rule holds both findings of the file, as before', () => {
	const wide: Exception = { file: W, reason: 'keeping everything' };
	expect(resolve([copy, pin], [wide])).toStrictEqual({
		findings: [
			{ ...copy, suppressedBy: wide },
			{ ...pin, suppressedBy: wide },
		],
		stale: [],
	});
});

test('a narrowed exception with no finding of its rule goes stale and names the rule', () => {
	expect(resolve([copy], [narrow]).stale).toStrictEqual([
		{
			code: 'stale-exception',
			target: W,
			message: 'exception for "action-input-pin" no longer covers anything: keeping foundry',
		},
	]);
});

test('a stale exception without rule keeps the former text', () => {
	expect(resolve([], [{ file: W, reason: 'r' }]).stale.map((f) => f.message)).toStrictEqual([
		'exception no longer covers anything: r',
	]);
});

test('{ file } and { file, rule } forms for one file: both hold, the first is shown, none is stale', () => {
	const wide: Exception = { file: W, reason: 'all' };
	const out = resolve([pin], [wide, narrow]);
	expect(out).toStrictEqual({ findings: [{ ...pin, suppressedBy: wide }], stale: [] });
	expect(resolve([pin], [narrow, wide]).findings).toStrictEqual([{ ...pin, suppressedBy: narrow }]);
});

test('a rule that does not suit the address form holds nothing and goes stale', () => {
	const odd: Exception = { file: W, rule: 'catalog-drift', reason: 'r' };
	const out = resolve([pin, copy], [odd]);
	expect(out.findings).toStrictEqual([pin, copy]);
	expect(out.stale.map((f) => f.message)).toStrictEqual([
		'exception for "catalog-drift" no longer covers anything: r',
	]);
});

const drift: Finding = {
	code: 'catalog-drift',
	target: 'catalogs.dev.vitest',
	message: 'm',
	catalog: 'dev',
	name: 'vitest',
};
const inline: Finding = {
	code: 'inline-version',
	target: 'package.json:vitest',
	message: 'm',
	name: 'vitest',
};

test('{ catalog, name, rule } holds entry drift and not inline-version of the same package', () => {
	const only: Exception = { catalog: 'dev', name: 'vitest', rule: 'catalog-drift', reason: 'r' };
	expect(resolve([drift, inline], [only])).toStrictEqual({
		findings: [{ ...drift, suppressedBy: only }, inline],
		stale: [],
	});
	const wide: Exception = { catalog: 'dev', name: 'vitest', reason: 'r' };
	expect(resolve([drift, inline], [wide]).findings.map((f) => f.suppressedBy)).toStrictEqual([
		wide,
		wide,
	]);
});

test('SUPPRESSIBLE is the codes of the address table without the unholdable ones, in its order', () => {
	expect(SUPPRESSIBLE.slice(0, 3)).toStrictEqual(['file-drift', 'file-missing', 'catalog-drift']);
	expect(SUPPRESSIBLE).toContain('action-input-pin');
	expect(SUPPRESSIBLE).not.toContain('engines-node');
	expect(SUPPRESSIBLE).not.toContain('stale-exception');
});

test('holdsItem: a narrowed exception holds a file and an entry only by the code of their state', () => {
	const at = (present: boolean) => ({ file: '.prototools', present });
	const entry = (present: boolean) => ({ catalog: 'dev', name: 'vitest', present, needed: true });
	const f = (rule?: FindingCode): Exception => ({ file: '.prototools', rule, reason: 'r' });
	const c = (rule?: FindingCode): Exception => ({
		catalog: 'dev',
		name: 'vitest',
		rule,
		reason: 'r',
	});
	expect(holdsItem([f('file-drift')], at(true))).toBe(true);
	expect(holdsItem([f('file-drift')], at(false))).toBe(false);
	expect(holdsItem([f('file-missing')], at(false))).toBe(true);
	expect(holdsItem([f('file-missing')], at(true))).toBe(false);
	expect(holdsItem([f('package-manager')], at(true))).toBe(false);
	expect(holdsItem([f()], at(true))).toBe(true);
	expect(holdsItem([f()], at(false))).toBe(true);
	expect(holdsItem([c('catalog-drift')], entry(true))).toBe(true);
	expect(holdsItem([c('catalog-drift')], entry(false))).toBe(false);
	expect(holdsItem([c('catalog-missing')], entry(false))).toBe(true);
	expect(holdsItem([c('catalog-missing')], entry(true))).toBe(false);
	expect(holdsItem([c('release-age-exclude')], entry(true))).toBe(false);
	expect(holdsItem([c()], entry(true))).toBe(true);
	expect(holdsItem([c()], entry(false))).toBe(true);
	expect(holdsItem([{ ...c(), name: 'other' }], entry(true))).toBe(false);
});

test('holdsItem: entry state unknown, an exception narrowed to either of the two codes holds it', () => {
	const c = (rule: FindingCode): Exception => ({ catalog: 'd', name: 'n', rule, reason: 'r' });
	const entry = { catalog: 'd', name: 'n', present: undefined, needed: true };
	expect(holdsItem([c('catalog-drift')], entry)).toBe(true);
	expect(holdsItem([c('catalog-missing')], entry)).toBe(true);
	expect(holdsItem([c('release-age-exclude')], entry)).toBe(false);
});

test.each<[boolean | undefined, boolean | undefined, FindingCode[]]>([
	[true, true, ['catalog-drift']],
	[true, false, ['catalog-unused']],
	[true, undefined, ['catalog-drift', 'catalog-unused']],
	[false, true, ['catalog-missing']],
	[false, false, ['catalog-missing']],
	[undefined, true, ['catalog-drift', 'catalog-missing']],
	[undefined, undefined, ['catalog-drift', 'catalog-missing', 'catalog-unused']],
])('holdsItem: entry present %p, needed %p: the codes %j hold', (present, needed, codes) => {
	const all: FindingCode[] = ['catalog-drift', 'catalog-missing', 'catalog-unused'];
	const held = [...all, 'inline-version' as const].filter((rule) =>
		holdsItem([{ catalog: 'd', name: 'n', rule, reason: 'r' }], {
			catalog: 'd',
			name: 'n',
			present,
			needed,
		}),
	);
	expect(held).toStrictEqual(codes);
});

test('holdsItem: the same package in another catalog does not hold the entry', () => {
	const other: Exception = { catalog: 'libs', name: 'vitest', reason: 'r' };
	const entry = { catalog: 'dev', name: 'vitest', present: true, needed: true };
	expect(holdsItem([other], entry)).toBe(false);
});

const FOUNDRY = {
	tool: 'foundry',
	action: 'foundry-rs/foundry-toolchain',
	input: 'version',
	prefix: 'v',
	version: '1.10.1',
} as const;
const TEXT = [
	'jobs:',
	'  a:',
	'    steps:',
	'      - uses: oven-sh/setup-bun@v2',
	'        with:',
	'          bun-version: 1.4.1',
	'      - uses: foundry-rs/foundry-toolchain@v1',
	'        with:',
	'          version: v1.10.0',
	'',
].join('\n');
const both = () =>
	testCanon({
		pins: { node: '25.4.1', pnpm: '10.99.0', bun: '1.4.5' },
		settings: {
			...TEST_SETTINGS,
			rules: { 'toolchain-pin': {}, 'action-input-pin': { pins: [FOUNDRY] } },
		},
	});

test('on disk: a narrowed exception fixes the bun copy and leaves foundry; a repeated check is clean', () => {
	const dir = repoDir({ [W]: TEXT });
	const synced = syncRepo(dir, both(), [narrow]);
	expect(synced.applied.map((d) => d.code)).toStrictEqual(['toolchain-pin']);
	expect(synced.held.map((d) => d.code)).toStrictEqual(['action-input-pin']);
	expect(readFileSync(join(dir, W), 'utf8')).toBe(TEXT.replace('1.4.1', '1.4.5'));
	const after = checkRepo(dir, both(), [narrow]).findings;
	expect(after.filter((f) => f.suppressedBy === undefined)).toStrictEqual([]);
	expect(after.map((f) => f.code)).toStrictEqual(['action-input-pin']);
});

test('on disk: an exception without rule leaves the file unchanged to the byte', () => {
	const dir = repoDir({ [W]: TEXT });
	const wide: Exception = { file: W, reason: 'all' };
	expect(syncRepo(dir, both(), [wide]).applied).toStrictEqual([]);
	expect(readFileSync(join(dir, W), 'utf8')).toBe(TEXT);
});

const TOOLCHAIN = () =>
	testCanon({
		pins: { node: '26.13.1', pnpm: '12.21.0' },
		files: [{ dest: '.prototools', content: 'node = "26.13.1"\npnpm = "12.21.0"\n' }],
		settings: { ...TEST_SETTINGS, rules: { 'toolchain-pin': {} } },
	});

test('on disk: file-missing over an existing .prototools does not hold it, copies follow the canon from the first sync', () => {
	const dir = repoDir({
		'.prototools': 'node = "24.11.0"\n',
		Dockerfile: 'FROM node:26.13.1-slim\n',
	});
	const hold: Exception[] = [{ file: '.prototools', rule: 'file-missing', reason: 'r' }];
	syncRepo(dir, TOOLCHAIN(), hold);
	expect(readFileSync(join(dir, 'Dockerfile'), 'utf8')).toBe('FROM node:26.13.1-slim\n');
	expect(syncRepo(dir, TOOLCHAIN(), hold).applied).toStrictEqual([]);
});

test('on disk: file-drift over an absent .prototools does not hold it, copies are fixed from the first sync', () => {
	const dir = repoDir({ Dockerfile: 'FROM node:24-slim\n' });
	const hold: Exception[] = [{ file: '.prototools', rule: 'file-drift', reason: 'r' }];
	syncRepo(dir, TOOLCHAIN(), hold);
	expect(readFileSync(join(dir, 'Dockerfile'), 'utf8')).toBe('FROM node:26-slim\n');
	expect(syncRepo(dir, TOOLCHAIN(), hold).applied).toStrictEqual([]);
});

const IMAGE = {
	image: 'example.test/tool',
	tagPrefix: 'v',
	catalog: 'dev',
	package: 'tool-pkg',
};
const IMAGES = () =>
	testCanon({
		pins: { node: '26.13.1' },
		catalogs: { dev: { 'tool-pkg': '1.66.1' } },
		settings: { ...TEST_SETTINGS, rules: { 'toolchain-pin': { images: [IMAGE] } } },
	});
// References to canon entries: exceptions on unreferenced entries are in the catalog-unused tests.
const REFS = catalogRefsFiles(IMAGES());
const entryOf = (dir: string) => readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8');

test('on disk: catalog-missing over a differing entry does not hold it, the tag follows the catalog in that sync', () => {
	const dir = repoDir({
		...REFS,
		'pnpm-workspace.yaml': 'catalogs:\n  dev:\n    tool-pkg: 1.60.0\n',
		'a.Dockerfile': 'FROM example.test/tool:v1.60.0\n',
	});
	const hold: Exception[] = [
		{ catalog: 'dev', name: 'tool-pkg', rule: 'catalog-missing', reason: 'r' },
	];
	syncRepo(dir, IMAGES(), hold);
	expect(entryOf(dir)).toContain('tool-pkg: 1.66.1');
	expect(readFileSync(join(dir, 'a.Dockerfile'), 'utf8')).toBe('FROM example.test/tool:v1.66.1\n');
});

test('on disk: catalog-drift over an absent entry does not hold it, the tag follows the catalog in that sync', () => {
	const dir = repoDir({
		...REFS,
		'pnpm-workspace.yaml': 'catalogs:\n  dev:\n    other: 1.0.0\n',
		'a.Dockerfile': 'FROM example.test/tool:v1.60.0\n',
	});
	const hold: Exception[] = [
		{ catalog: 'dev', name: 'tool-pkg', rule: 'catalog-drift', reason: 'r' },
	];
	syncRepo(dir, IMAGES(), hold);
	expect(entryOf(dir)).toContain('tool-pkg: 1.66.1');
	expect(readFileSync(join(dir, 'a.Dockerfile'), 'utf8')).toBe('FROM example.test/tool:v1.66.1\n');
});

test('on disk without rule: the same four states behave as before, the file and the entry are held', () => {
	const whole: Exception[] = [{ file: '.prototools', reason: 'r' }];
	const present = repoDir({
		'.prototools': 'node = "24.11.0"\n',
		Dockerfile: 'FROM node:24-slim\n',
	});
	syncRepo(present, TOOLCHAIN(), whole);
	expect(readFileSync(join(present, 'Dockerfile'), 'utf8')).toBe('FROM node:24-slim\n');
	const absent = repoDir({ Dockerfile: 'FROM node:24-slim\n' });
	syncRepo(absent, TOOLCHAIN(), whole);
	expect(readFileSync(join(absent, 'Dockerfile'), 'utf8')).toBe('FROM node:24-slim\n');
	const held: Exception[] = [{ catalog: 'dev', name: 'tool-pkg', reason: 'r' }];
	for (const ws of [
		'catalogs:\n  dev:\n    tool-pkg: 1.60.0\n',
		'catalogs:\n  dev:\n    other: 1.0.0\n',
	]) {
		const dir = repoDir({
			...REFS,
			'pnpm-workspace.yaml': ws,
			'a.Dockerfile': 'FROM example.test/tool:v1.60.0\n',
		});
		syncRepo(dir, IMAGES(), held);
		expect(readFileSync(join(dir, 'a.Dockerfile'), 'utf8')).toBe(
			'FROM example.test/tool:v1.60.0\n',
		);
	}
});

const readTag = (dir: string) => readFileSync(join(dir, 'a.Dockerfile'), 'utf8');
const TAG = 'FROM example.test/tool:v1.60.0\n';
const entryHold = (rule: FindingCode): Exception[] => [
	{ catalog: 'dev', name: 'tool-pkg', rule, reason: 'r' },
];

test.each([
	['catalog-drift', TAG],
	['catalog-missing', TAG],
	['release-age-exclude', 'FROM example.test/tool:v1.66.1\n'],
] as const)('on disk: workspace not parsed, rule %s: the entry state is unknown', (rule, tag) => {
	const dir = repoDir({
		...REFS,
		'pnpm-workspace.yaml':
			'<<<<<<< ours\ncatalogs:\n  dev:\n    tool-pkg: 1.60.0\n=======\n>>>>>>> theirs\n',
		'a.Dockerfile': TAG,
	});
	syncRepo(dir, IMAGES(), entryHold(rule));
	expect(readTag(dir)).toBe(tag);
});

test.each([
	['catalog-missing', TAG],
	['catalog-drift', 'FROM example.test/tool:v1.66.1\n'],
] as const)('on disk: an entry with an empty value counts as absent, rule %s', (rule, tag) => {
	const dir = repoDir({
		...REFS,
		'pnpm-workspace.yaml': 'catalogs:\n  dev:\n    tool-pkg:\n',
		'a.Dockerfile': TAG,
	});
	syncRepo(dir, IMAGES(), entryHold(rule));
	expect(readTag(dir)).toBe(tag);
});

test('on disk: .prototools is a directory: the file is "absent", file-drift does not hold it, copies follow the canon', () => {
	const dir = repoDir({ '.prototools/keep': '', Dockerfile: 'FROM node:24-slim\n' });
	const found = checkRepo(dir, TOOLCHAIN(), [
		{ file: '.prototools', rule: 'file-drift', reason: 'r' },
	]).findings;
	const open = found.filter((f) => f.suppressedBy === undefined).map((f) => f.code);
	expect(open).toContain('file-missing');
	expect(open).toContain('stale-exception');
	expect(open).toContain('toolchain-pin');
});

test('on disk: a repository without pnpm-workspace.yaml: the entry is "absent", catalog-drift does not hold it', () => {
	const dir = repoDir({ 'a.Dockerfile': TAG });
	syncRepo(dir, IMAGES(), entryHold('catalog-drift'));
	expect(readTag(dir)).toBe('FROM example.test/tool:v1.66.1\n');
});

const NEWER = 'FROM example.test/tool:v1.66.1\n';

// Entries without references: `present` is a file that holds the entry.
const present = 'catalogs:\n  dev:\n    tool-pkg: 1.60.0\n';
const codesOf = (dir: string, exceptions: Exception[]) =>
	checkRepo(dir, IMAGES(), exceptions).findings.map((f) => [f.code, f.suppressedBy?.reason]);

test.each([
	['no rule', { catalog: 'dev', name: 'tool-pkg', reason: 'r' }],
	['rule catalog-unused', entryHold('catalog-unused')[0] as Exception],
])('on disk: exception %s holds catalog-unused, the entry and the tag stay', (_, e) => {
	const dir = repoDir({ 'pnpm-workspace.yaml': present, 'a.Dockerfile': TAG });
	const { applied, held } = syncRepo(dir, IMAGES(), [e]);
	expect(applied).toStrictEqual([]);
	expect(held.map((d) => d.code)).toStrictEqual(['catalog-unused']);
	expect(entryOf(dir)).toBe(present);
	expect(readTag(dir)).toBe(TAG);
	expect(codesOf(dir, [e])).toStrictEqual([['catalog-unused', 'r']]);
});

test('on disk: catalog-drift over an unneeded entry does not hold it: entry deleted, tag moved in that sync', () => {
	const dir = repoDir({ 'pnpm-workspace.yaml': present, 'a.Dockerfile': TAG });
	const hold = entryHold('catalog-drift');
	const { applied, held } = syncRepo(dir, IMAGES(), hold);
	expect(applied.map((d) => d.code)).toStrictEqual(['catalog-unused', 'toolchain-pin']);
	expect(held).toStrictEqual([]);
	expect(entryOf(dir)).toBe('');
	expect(readTag(dir)).toBe(NEWER);
	expect(codesOf(dir, hold)).toStrictEqual([['stale-exception', undefined]]);
	expect(syncRepo(dir, IMAGES(), hold).applied).toStrictEqual([]);
});

test.each([
	['catalog-drift', TAG],
	['catalog-unused', TAG],
	['catalog-missing', NEWER],
] as const)(
	'on disk: no reference, but package.json did not parse, rule %s: whether the entry is needed is unknown',
	(rule, tag) => {
		const dir = repoDir({
			'pnpm-workspace.yaml': present,
			'package.json': '{',
			'a.Dockerfile': TAG,
		});
		syncRepo(dir, IMAGES(), entryHold(rule));
		expect(readTag(dir)).toBe(tag);
		expect(entryOf(dir)).toBe(present);
	},
);

// The reference could be in overrides of the unparsed file: with none in package.json any of the three codes fits.
test.each([
	['no reference', 'catalog-unused', {}, TAG],
	['no reference', 'catalog-drift', {}, TAG],
	['a reference exists', 'catalog-unused', REFS, NEWER],
] as const)('on disk: workspace not parsed, %s, rule %s', (_, rule, refs, tag) => {
	const dir = repoDir({ ...refs, 'pnpm-workspace.yaml': 'a: [\n', 'a.Dockerfile': TAG });
	syncRepo(dir, IMAGES(), entryHold(rule));
	expect(readTag(dir)).toBe(tag);
});

test.each([
	['catalog-drift', TAG],
	['catalog-missing', NEWER],
] as const)(
	'on disk: an entry behind a YAML alias exists, its code holds the tag, rule %s',
	(rule, tag) => {
		const shared = 'base: &base\n  tool-pkg: 1.60.0\ncatalogs:\n  dev: *base\n';
		const dir = repoDir({ ...REFS, 'pnpm-workspace.yaml': shared, 'a.Dockerfile': TAG });
		syncRepo(dir, IMAGES(), entryHold(rule));
		expect(readTag(dir)).toBe(tag);
		expect(entryOf(dir)).toBe(shared);
	},
);
