import * as fs from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { check, checkRepo, plan, syncRepo } from './check.ts';
import { isDrift } from './findings.ts';
import { loadRepo } from './repo.ts';
import { ioError, repoDir, testCanon, testRepo } from './testkit.ts';
import { ACME_SETTINGS } from './testkit-sources.ts';

const canon = testCanon();
const FILE = '.moon/workspace.yml';
const PKG = JSON.stringify({ name: 'r', packageManager: 'pnpm@10.99.0' });
const MESSAGE = `vcs.defaultBranch is not set — moon falls back to "master", and CI on a push to main dies with "ambiguous argument 'master'"`;
const REPORT = `vcs is not a map — set vcs.defaultBranch (main, the branch the canon's stack workflow runs on) by hand`;
const LIVE = `$schema: 'https://moonrepo.dev/schemas/workspace.json'

# The projects of the repository — é.
projects:
  app: 'apps/app' # the main application

vcs:
  client: 'git'
`;
const run = (yaml: string | Error | null, exceptions: { file: string; reason: string }[] = []) =>
	check(
		testRepo(canon, { [FILE]: yaml instanceof Error ? { failed: yaml } : yaml }),
		canon,
		exceptions,
	);
const rows = (yaml: string | Error | null) => run(yaml).map((f) => [f.code, f.target, f.message]);

test('vcs.defaultBranch set (main, trunk) gives no findings', () => {
	expect(run("vcs:\n  defaultBranch: 'main'\n")).toStrictEqual([]);
	expect(run('vcs:\n  client: git\n  defaultBranch: trunk\n')).toStrictEqual([]);
});

test('no vcs: drift with target, message, fix and a yaml-set edit', () => {
	const drifts = plan(testRepo(canon, { [FILE]: "projects:\n  app: 'apps/app'\n" }), canon);
	expect(drifts).toStrictEqual([
		{
			code: 'moon-default-branch',
			target: '.moon/workspace.yml:vcs.defaultBranch',
			file: '.moon/workspace.yml',
			message: MESSAGE,
			fix: '.moon/workspace.yml vcs.defaultBranch: — → main',
			change: {
				file: '.moon/workspace.yml',
				kind: 'yaml-set',
				path: ['vcs', 'defaultBranch'],
				value: 'main',
			},
		},
	]);
});

test("vcs without defaultBranch, defaultBranch '' and defaultBranch 7 are drift", () => {
	const fixes = (yaml: string) => plan(testRepo(canon, { [FILE]: yaml }), canon).map((d) => d.fix);
	expect(fixes("vcs:\n  client: 'git'\n")).toStrictEqual([`${FILE} vcs.defaultBranch: — → main`]);
	expect(fixes("vcs:\n  defaultBranch: ''\n")).toStrictEqual([
		`${FILE} vcs.defaultBranch: "" → main`,
	]);
	expect(fixes('vcs:\n  defaultBranch: 7\n')).toStrictEqual([
		`${FILE} vcs.defaultBranch: 7 → main`,
	]);
});

test('an empty file is drift', () => {
	expect(rows('')).toStrictEqual([
		['moon-default-branch', '.moon/workspace.yml:vcs.defaultBranch', MESSAGE],
	]);
});

test('vcs without a value and vcs: git give a report without an edit, the plan is empty', () => {
	for (const yaml of ['vcs:\n', 'vcs: git\n']) {
		const repo = testRepo(canon, { [FILE]: yaml });
		const found = check(repo, canon, []);
		expect(found.map((f) => [f.code, f.target, f.message])).toStrictEqual([
			['moon-default-branch', '.moon/workspace.yml:vcs.defaultBranch', REPORT],
		]);
		expect(found.map(isDrift)).toStrictEqual([false]);
		expect(plan(repo, canon).filter((d) => d.code === 'moon-default-branch')).toStrictEqual([]);
	}
});

test('no file: no findings; sync does not create the file', () => {
	expect(check(testRepo(canon, {}), canon, [])).toStrictEqual([]);
	const dir = repoDir({ 'package.json': PKG });
	syncRepo(dir, canon, []);
	expect(fs.existsSync(join(dir, FILE))).toBe(false);
});

test('a YAML error, a read failure and a top-level list give exactly one unreadable-file, sync writes no file', () => {
	expect(rows('vcs: [\n')).toHaveLength(1);
	expect(rows('vcs: [\n')[0]?.slice(0, 2)).toStrictEqual(['unreadable-file', FILE]);
	expect(rows(ioError('EACCES', 'denied'))).toStrictEqual([
		['unreadable-file', FILE, `${FILE} does not parse: EACCES: denied`],
	]);
	expect(rows('- a\n')).toStrictEqual([
		['unreadable-file', FILE, `${FILE} does not parse: top level is not a map`],
	]);
	const dir = repoDir({ 'package.json': PKG, [FILE]: '- a\n' });
	expect(syncRepo(dir, canon, []).applied).toStrictEqual([]);
	expect(fs.readFileSync(join(dir, FILE), 'utf8')).toBe('- a\n');
});

test('sync on a live workspace adds one line; a second sync edits nothing; check is clean', () => {
	const dir = repoDir({ 'package.json': PKG, [FILE]: LIVE });
	expect(syncRepo(dir, canon, []).applied).toHaveLength(1);
	expect(fs.readFileSync(join(dir, FILE), 'utf8')).toBe(`${LIVE}  defaultBranch: main\n`);
	expect(syncRepo(dir, canon, []).applied).toHaveLength(0);
	// renovate-preset goes red for any repo without a Renovate config and is unrelated to this rule.
	const after = check(loadRepo(dir, canon), canon, []).filter((f) => f.code !== 'renovate-preset');
	expect(after).toStrictEqual([]);
});

test('an exception on the file holds the drift and the report; sync does not touch the file', () => {
	const reason = 'the default branch is set differently';
	const exceptions = [{ file: FILE, reason }];
	for (const yaml of ["projects:\n  app: 'apps/app'\n", 'vcs: git\n']) {
		expect(run(yaml, exceptions).map((f) => [f.code, f.suppressedBy?.reason])).toStrictEqual([
			['moon-default-branch', reason],
		]);
		const dir = repoDir({ 'package.json': PKG, [FILE]: yaml });
		expect(syncRepo(dir, canon, exceptions).applied).toStrictEqual([]);
		expect(fs.readFileSync(join(dir, FILE), 'utf8')).toBe(yaml);
	}
});

test('an exception without a finding is stale-exception', () => {
	const found = run('vcs:\n  defaultBranch: main\n', [{ file: FILE, reason: 'not needed' }]);
	expect(found.map((f) => [f.code, f.target])).toStrictEqual([['stale-exception', FILE]]);
});

test('loadRepo from disk reads MOON_WORKSPACE', () => {
	const dir = repoDir({ [FILE]: 'vcs:\n  defaultBranch: main\n' });
	expect(loadRepo(dir, canon).moonWorkspace).toStrictEqual({ vcs: { defaultBranch: 'main' } });
});

test('an explicit top-level null (~, null) gives one unreadable-file, sync writes no file; a comment and spaces make an empty file', () => {
	for (const yaml of ['~\n', 'null\n']) {
		expect(rows(yaml)).toStrictEqual([
			['unreadable-file', FILE, `${FILE} does not parse: top level is not a map`],
		]);
		const dir = repoDir({ 'package.json': PKG, [FILE]: yaml });
		expect(syncRepo(dir, canon, []).applied).toStrictEqual([]);
		expect(fs.readFileSync(join(dir, FILE), 'utf8')).toBe(yaml);
	}
	for (const yaml of ['# only a comment\n', '  \n']) {
		expect(rows(yaml)).toStrictEqual([
			['moon-default-branch', '.moon/workspace.yml:vcs.defaultBranch', MESSAGE],
		]);
	}
});

test('.moon/workspace.yaml is the same config: the finding has its path, sync writes to it', () => {
	const YAML = '.moon/workspace.yaml';
	const yaml = "projects:\n  app: 'apps/app'\n";
	const dir = repoDir({ 'package.json': PKG, [YAML]: yaml });
	expect(
		check(loadRepo(dir, canon), canon, [])
			.filter((f) => f.code !== 'renovate-preset')
			.map((f) => [f.code, f.target]),
	).toStrictEqual([['moon-default-branch', '.moon/workspace.yaml:vcs.defaultBranch']]);
	syncRepo(dir, canon, []);
	expect(fs.readFileSync(join(dir, YAML), 'utf8')).toBe(`${yaml}vcs:\n  defaultBranch: main\n`);
	expect(fs.existsSync(join(dir, FILE))).toBe(false);
});

test('both files: only .yml is read and edited', () => {
	const dir = repoDir({
		'package.json': PKG,
		[FILE]: 'projects: {}\n',
		'.moon/workspace.yaml': 'projects: {}\n',
	});
	syncRepo(dir, canon, []);
	expect(fs.readFileSync(join(dir, FILE), 'utf8')).toBe(
		'projects: {}\nvcs:\n  defaultBranch: main\n',
	);
	expect(fs.readFileSync(join(dir, '.moon/workspace.yaml'), 'utf8')).toBe('projects: {}\n');
});

test('an exception on the .yaml path holds the finding; on .yml it does not (stale)', () => {
	const files = { '.moon/workspace.yaml': 'projects: {}\n' };
	const hold = (file: string) =>
		check(testRepo(canon, files), canon, [{ file, reason: 'r' }]).map((f) => [
			f.code,
			f.suppressedBy?.reason,
		]);
	expect(hold('.moon/workspace.yaml')).toStrictEqual([['moon-default-branch', 'r']]);
	expect(hold(FILE).map((r) => r[0])).toStrictEqual(['moon-default-branch', 'stale-exception']);
});

// A foreign canon: the branch and explanation come from the rule parameters, not from engine literals.
const acme = testCanon({ settings: ACME_SETTINGS });
const TRUNK_MESSAGE = `vcs.defaultBranch is not set — moon falls back to "master", and CI on a push to trunk dies with "ambiguous argument 'master'"`;
const TRUNK_REPORT =
	'vcs is not a map — set vcs.defaultBranch (trunk, the branch acme CI runs on) by hand';

test('a foreign canon: the plan names its branch in the message, fix and edit', () => {
	const drifts = plan(testRepo(acme, { [FILE]: "projects:\n  app: 'apps/app'\n" }), acme);
	expect(drifts.filter((d) => d.code === 'moon-default-branch')).toStrictEqual([
		{
			code: 'moon-default-branch',
			target: '.moon/workspace.yml:vcs.defaultBranch',
			file: FILE,
			message: TRUNK_MESSAGE,
			fix: '.moon/workspace.yml vcs.defaultBranch: — → trunk',
			change: {
				file: FILE,
				kind: 'yaml-set',
				path: ['vcs', 'defaultBranch'],
				value: 'trunk',
			},
		},
	]);
});

test('a foreign canon: checkRepo and syncRepo go through the rule table, branch and explanation from parameters', () => {
	const noVcs = repoDir({ 'package.json': PKG, [FILE]: "projects:\n  app: 'apps/app'\n" });
	const found = checkRepo(noVcs, acme, []).findings.filter((f) => f.code === 'moon-default-branch');
	expect(found.map((f) => f.message)).toStrictEqual([TRUNK_MESSAGE]);
	syncRepo(noVcs, acme, []);
	expect(fs.readFileSync(join(noVcs, FILE), 'utf8')).toBe(
		"projects:\n  app: 'apps/app'\nvcs:\n  defaultBranch: trunk\n",
	);
	const scalar = repoDir({ 'package.json': PKG, [FILE]: 'vcs: git\n' });
	const report = checkRepo(scalar, acme, []).findings.filter(
		(f) => f.code === 'moon-default-branch',
	);
	expect(report.map((f) => f.message)).toStrictEqual([TRUNK_REPORT]);
});
