import * as fs from 'node:fs';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { expect, spyOn, test } from 'bun:test';

import type { Canon } from './canon.ts';
import { check, checkRepo, syncRepo } from './check.ts';
import {
	fakePeersReader,
	fakeRepoRulesReader,
	repoDir,
	repoRulesRun,
	testCanon,
	testRepo,
} from './testkit.ts';
import { ACME_SETTINGS, TEST_RENOVATE_PRESET } from './testkit-sources.ts';

// A Renovate config on the canon preset: the exception and catalog tests are not about the bot.
const RENOVATE = { 'renovate.json5': `{ extends: ['${TEST_RENOVATE_PRESET}'] }\n` };

const realWrite = fs.writeFileSync;

const canon = testCanon({
	files: [{ dest: '.editorconfig', content: 'root = true\n' }],
	catalogs: { dev: { oxlint: '1.83.0' } },
});

test('fixture: a repository that agrees with the canon has no findings', () => {
	const canon = testCanon({
		files: [{ dest: '.editorconfig', content: 'root = true\n' }],
		catalogs: { dev: { oxlint: '1.83.0' }, libs: { react: '19.2.7' } },
	});
	expect(check(testRepo(canon), canon, [])).toEqual([]);
});

// The canon places the Renovate config itself: the fixture adds no second one, the content is the canon's.
test("fixture: the canon's Renovate config displaces its own, the repository has exactly one version", () => {
	const seeded = testCanon({
		files: [
			{
				dest: 'renovate.json5',
				content: `{ extends: ['${TEST_RENOVATE_PRESET}', 'from the canon'] }\n`,
				strategy: 'create-if-absent',
			},
		],
	});
	const repo = testRepo(seeded);
	expect(repo.renovate?.config).toEqual({ extends: [TEST_RENOVATE_PRESET, 'from the canon'] });
	expect(check(repo, seeded, [])).toEqual([]);
});

test('fixture: null in the overrides deletes the file, and the rule that needs it speaks up', () => {
	expect(check(testRepo(canon, { 'renovate.json5': null }), canon, []).map((f) => f.code)).toEqual([
		'renovate-preset',
	]);
	expect(check(testRepo(canon, { '.editorconfig': null }), canon, []).map((f) => f.code)).toEqual([
		'file-missing',
	]);
});

test('an exception on .prototools also holds packageManager, in sync and in check', () => {
	const repo = repoDir({
		...RENOVATE,
		'.prototools': 'pnpm = "11.1.2"\n',
		'package.json': '{ "name": "r", "packageManager": "pnpm@11.1.2" }',
	});
	const withPrototools: Canon = {
		...canon,
		files: [{ dest: '.prototools', content: 'pnpm = "10.99.0"\n' }],
	};
	const exceptions = [{ file: '.prototools', reason: 'the new pin is not verified yet' }];

	const { applied, held } = syncRepo(repo, withPrototools, exceptions);
	expect(applied).toEqual([]);
	expect(held.map((f) => f.code).sort()).toEqual(['file-drift', 'package-manager']);
	expect(readFileSync(join(repo, 'package.json'), 'utf8')).toContain('pnpm@11.1.2');

	const { findings } = checkRepo(repo, withPrototools, exceptions);
	expect(findings.filter((f) => !f.suppressedBy)).toEqual([]);
	expect(findings.map((f) => f.code).sort()).toEqual(['file-drift', 'package-manager']);
});

test('an exception that matched nothing is the only finding: stale-exception', () => {
	const empty = testCanon();
	const codes = check(testRepo(empty), empty, [
		{ file: '.no-such-file', reason: 'gone stale' },
	]).map((f) => f.code);
	expect(codes).toEqual(['stale-exception']);
});

test('an exception that matched a finding does not stop another from being stale', () => {
	const findings = check(testRepo(canon, { '.editorconfig': null }), canon, [
		{ file: '.editorconfig', reason: 'legitimate indent' },
		{ file: '.no-such-file', reason: 'gone stale' },
	]);
	const editorconfig = findings.find((f) => f.target === '.editorconfig');
	expect(editorconfig?.code).toBe('file-missing');
	expect(editorconfig?.suppressedBy?.reason).toBe('legitimate indent');
	const stale = findings.filter((f) => f.code === 'stale-exception');
	expect(stale).toHaveLength(1);
	expect(stale[0]?.target).toBe('.no-such-file');
});

const OVERRIDES = `overrides:
  "pkg>dep": "git+https://github.com/example/some-long-fork-name.git#${'a'.repeat(40)}"
  # a long plain scalar
  plain: some very long plain scalar value that goes well past the eighty column limit of yaml
`;
const WS_BEFORE = `packages:
  - packages/*

catalogs:
  # from the canon — é
  dev:
    oxlint: 1.70.0

${OVERRIDES}`;

// References to two dev entries: without a reference a catalog entry is not needed.
const TWO_REFS = '{ "devDependencies": { "oxlint": "catalog:dev", "typescript": "catalog:dev" } }';

// WS_BEFORE with the release-age key: the test canon requires it.
const WS_BEFORE_AGED = WS_BEFORE.replace('catalogs:', 'minimumReleaseAge: 1440\ncatalogs:');

test('check aggregates findings from different sources: a file and a catalog at once', () => {
	const codes = check(
		testRepo(canon, { '.editorconfig': 'broken\n', 'pnpm-workspace.yaml': WS_BEFORE }),
		canon,
		[],
	).map((f) => f.code);
	expect(codes).toContain('file-drift');
	expect(codes).toContain('catalog-drift');
});

// The order of findings is part of CLI output: the plan (files, catalogs, packageManager), unreadable files,
// inline-version, engines-node, renovate-preset, dependabot-config; stale exceptions come last.
test('check: finding order is plan, unreadable-file, deps.ts rules, stale-exception', () => {
	const findings = check(
		testRepo(canon, {
			'.editorconfig': null,
			'package.json': '{ "packageManager": "pnpm@1.0.0", "engines": { "node": "^24" } }',
			'packages/a/package.json': '{ "devDependencies": { "oxlint": "1.70.0" } }',
			'packages/b/package.json': '{',
			'renovate.json5': null,
			'.github/dependabot.yml': 'version: 2\n',
		}),
		canon,
		[{ file: '.no-such-file', reason: 'gone stale' }],
	);
	expect(findings.map((f) => f.code)).toEqual([
		'file-missing',
		'package-manager',
		'unreadable-file',
		'inline-version',
		'engines-node',
		'renovate-preset',
		'dependabot-config',
		'stale-exception',
	]);
});

test('check: finding order follows RULE_NAMES, not the order of the rules keys in settings', () => {
	const repo = {
		'.editorconfig': 'broken\n',
		'package.json': '{ "packageManager": "pnpm@1.0.0", "engines": { "node": "^24" } }',
		'renovate.json5': null,
		'.github/dependabot.yml': 'version: 2\n',
		'.moon/toolchain.yml': 'node: {}\n',
	};
	const reversed = {
		...canon,
		settings: {
			...canon.settings,
			rules: Object.fromEntries(Object.entries(canon.settings.rules).reverse()),
		},
	};
	expect(Object.keys(reversed.settings.rules)).not.toStrictEqual(Object.keys(canon.settings.rules));
	const codes = (c: Canon) => check(testRepo(c, repo), c, []).map((f) => f.code);
	expect(codes(reversed)).toStrictEqual(codes(canon));
	expect(codes(canon)).toStrictEqual([
		'file-drift',
		'package-manager',
		'engines-node',
		'renovate-preset',
		'dependabot-config',
		'moon-v1-toolchain',
	]);
});

test('sync leaves a file held by an exception, and check after it has no stale-exception', () => {
	const repo = repoDir({ ...RENOVATE, '.editorconfig': 'own indent é\n' });
	const exceptions = [{ file: '.editorconfig', reason: 'legitimate indent é' }];
	const { applied, held } = syncRepo(repo, canon, exceptions);
	expect(applied).toEqual([]);
	expect(held.map((f) => [f.code, f.suppressedBy?.reason])).toEqual([
		['file-drift', 'legitimate indent é'],
	]);
	expect(readFileSync(join(repo, '.editorconfig'), 'utf8')).toBe('own indent é\n');
	expect(checkRepo(repo, canon, exceptions).findings.filter((f) => !f.suppressedBy)).toEqual([]);
});

test('sync keeps a catalog entry held by catalog+name and applies the rest', () => {
	const repo = repoDir({
		...RENOVATE,
		'pnpm-workspace.yaml': WS_BEFORE_AGED,
		'package.json': TWO_REFS,
	});
	// A second dev catalog entry: a neighbouring entry in the same file must not overwrite the held one
	// (the applier writes pnpm-workspace.yaml whole, once).
	const twoEntries: Canon = {
		...canon,
		catalogs: { dev: { oxlint: '1.83.0', typescript: '7.0.2' } },
	};
	const exceptions = [{ catalog: 'dev', name: 'oxlint', reason: 'waiting for an upstream fix' }];
	const { applied, held } = syncRepo(repo, twoEntries, exceptions);
	expect(applied.map((d) => d.target).sort()).toEqual(['.editorconfig', 'catalogs.dev.typescript']);
	expect(held.map((f) => f.target)).toEqual(['catalogs.dev.oxlint']);
	expect(readFileSync(join(repo, '.editorconfig'), 'utf8')).toBe('root = true\n');
	const workspace = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8');
	expect(workspace).toContain('oxlint: 1.70.0');
	expect(workspace).toContain('typescript: 7.0.2');
	expect(workspace).toContain('  # from the canon — é\n  dev:');
	expect(workspace.slice(workspace.indexOf('overrides:'))).toBe(OVERRIDES);
	expect(checkRepo(repo, twoEntries, exceptions).findings.filter((f) => !f.suppressedBy)).toEqual(
		[],
	);
});

test('sync without exceptions applies the whole plan, as before', () => {
	const repo = repoDir({ '.editorconfig': 'broken\n' });
	const { applied, held } = syncRepo(repo, canon, []);
	expect(applied.map((d) => d.code)).toEqual(['file-drift']);
	expect(held).toEqual([]);
	expect(readFileSync(join(repo, '.editorconfig'), 'utf8')).toBe('root = true\n');
});

test('check: renovate-preset is checked in every repo, without groups or pnpm-workspace', () => {
	const bare = testCanon();
	const codes = check(
		testRepo(bare, { 'renovate.json5': null, 'pnpm-workspace.yaml': null }),
		bare,
		[],
	).map((f) => f.code);
	expect(codes).toContain('renovate-preset');
});

test('no exception suppresses renovate-preset and dependabot-config: the exceptions come out stale-exception', () => {
	const bare = testCanon();
	const findings = check(
		testRepo(bare, {
			'renovate.json5': null,
			'.github/dependabot.yml':
				'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n',
		}),
		bare,
		[
			{ file: 'renovate.json5', reason: 'r' },
			{ file: '.github/dependabot.yml', reason: 'r' },
		],
	);
	for (const code of ['renovate-preset', 'dependabot-config'] as const) {
		const f = findings.find((x) => x.code === code);
		expect(f).toBeDefined();
		expect(f?.suppressedBy).toBeUndefined();
	}
	expect(findings.filter((f) => f.code === 'stale-exception')).toHaveLength(2);
});

test('a broken root package.json is one unreadable-file finding, with and without pnpm-workspace.yaml', () => {
	const bare = testCanon();
	for (const withWorkspace of [true, false]) {
		const unreadable = check(
			testRepo(bare, {
				'package.json': '{ "name": "r", ',
				'pnpm-workspace.yaml': withWorkspace ? 'packages:\n  - packages/*\n' : null,
			}),
			bare,
			[],
		).filter((f) => f.code === 'unreadable-file');
		expect(
			unreadable.map((f) => f.target),
			`workspace: ${withWorkspace}`,
		).toEqual(['package.json']);
	}
});

// `sync` writes each file once, however many findings it holds.
test('syncRepo: two catalog drifts, packageManager and a file, one write per path', () => {
	const repo = repoDir({
		...RENOVATE,
		'pnpm-workspace.yaml': 'packages:\n  - packages/*\nminimumReleaseAge: 1440\n',
		'package.json': '{ "packageManager": "pnpm@1.0.0" }\n',
		'packages/a/package.json': TWO_REFS,
	});
	const twoEntries: Canon = {
		...canon,
		catalogs: { dev: { oxlint: '1.83.0', typescript: '7.0.2' } },
	};
	const writes: string[] = [];
	const spy = spyOn(fs, 'writeFileSync').mockImplementation(((path: string, data: string) => {
		writes.push(relative(repo, path));
		return realWrite(path, data);
	}) as typeof fs.writeFileSync);
	try {
		expect(syncRepo(repo, twoEntries, []).applied).toHaveLength(4);
	} finally {
		spy.mockRestore();
	}
	expect(writes.toSorted()).toEqual(['.editorconfig', 'package.json', 'pnpm-workspace.yaml']);
});

const rulesCanon: Canon = { ...canon, rules: ['repo-rules'] };
const CLEAN_REPO = { ...RENOVATE, '.editorconfig': 'root = true\n' };
const RR_EMPTY = repoRulesRun(0, { violations: [], stale: [], notes: [] });
const RR_LONG = repoRulesRun(1, {
	violations: [{ rule: 'max-lines', path: 'src/a.ts', line: 801, message: '812 lines' }],
	stale: [],
	notes: [],
});

test('checkRepo: group findings come after the snapshot rules and before stale-exception, no exception holds them', () => {
	const repo = repoDir({ ...RENOVATE, '.github/dependabot.yml': 'version: 2\n' });
	const port = fakeRepoRulesReader(RR_LONG);
	const report = checkRepo(repo, rulesCanon, [{ file: 'src/a.ts', reason: 'legacy' }], {
		ports: { 'repo-rules': port.read },
		env: {},
	});
	expect(report.findings.map((f) => [f.code, f.suppressedBy])).toStrictEqual([
		['file-missing', undefined],
		['dependabot-config', undefined],
		['repo-rules-violation', undefined],
		['stale-exception', undefined],
	]);
	expect(report.notes).toStrictEqual([
		'repo-rules diff: skipped (no --base outside GitHub Actions)',
	]);
});

test("checkRepo: --base and the inputs' environment reach the group", () => {
	const repo = repoDir(CLEAN_REPO);
	const port = fakeRepoRulesReader(RR_EMPTY, RR_EMPTY);
	const env = { X: '1' };
	checkRepo(repo, rulesCanon, [], { ports: { 'repo-rules': port.read }, env, base: 'origin/main' });
	expect(port.calls).toStrictEqual([
		{ argv: ['-C', repo, 'check', '--json'], env },
		{ argv: ['-C', repo, 'diff', '--json', '--base', 'origin/main'], env },
	]);
});

test('checkRepo: a group enabled with no inputs is a walk Error', () => {
	expect(() => checkRepo(repoDir(CLEAN_REPO), rulesCanon, [])).toThrow(
		new Error('rule group "repo-rules" is enabled but has no port'),
	);
});

// Group hints name the command of the run's canon: checkRepo puts its canon into the group context.
test("checkRepo: stale hints of the peers and repo-rules groups name the run canon's command", () => {
	const acme = testCanon({ rules: ['peers', 'repo-rules'], settings: ACME_SETTINGS });
	const stalePeer = { importer: '.', peer: 'viem', kind: 'conflict' };
	const repo = repoDir({
		...CLEAN_REPO,
		'pnpm-lock.yaml': 'lockfileVersion: x\n',
		'.acme-peers-baseline.json': JSON.stringify({ version: 1, peers: [stalePeer] }),
	});
	const peers = fakePeersReader({ status: 0, signal: null, stdout: '{}', stderr: '' });
	const rr = fakeRepoRulesReader(
		repoRulesRun(0, {
			violations: [],
			stale: [{ rule: 'max-lines', path: 'src/a.ts', baseline: 2, actual: 1 }],
			notes: [],
		}),
	);
	const { findings } = checkRepo(repo, acme, [], {
		ports: { peers: peers.read, 'repo-rules': rr.read },
		env: {},
	});
	const message = (code: string) => findings.find((f) => f.code === code)?.message;
	expect(message('stale-peer-baseline')).toEndWith('drop it with: acme peers-baseline');
	expect(message('stale-repo-rules-baseline')).toEndWith('lower it with: acme repo-rules baseline');
});
