import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import { DEFAULT_TEST_GLOBS } from './config.mjs';
import { cleanup, CLI, cli, lines, repo } from './testkit.ts';

afterAll(cleanup);

const DISABLE = '// eslint-disable-next-line no-console\nconsole.log(1);\n';
const USAGE =
	'usage: repo-rules [-C <dir>] check [--json]\n' +
	'       repo-rules [-C <dir>] diff [--base <ref>] [--json]\n' +
	'       repo-rules [-C <dir>] baseline [--init] [--allow-grow]\n' +
	'       repo-rules [-C <dir>] baseline --drop-fixed';

describe('repo-rules CLI', () => {
	test('check: violations print path:line rule message, exit 1', () => {
		const r = repo({ 'src/a.ts': DISABLE });
		const res = cli(['-C', r.root, 'check']);
		expect(res.code).toBe(1);
		expect(res.stdout).toBe(
			'src/a.ts:1  suppression-reason  eslint-disable-next-line without a reason\n' +
				'repo-rules: 1 violation(s), 0 stale, 4 rule(s) checked\n',
		);
	});
	test('check --json', () => {
		const r = repo({ 'src/a.ts': DISABLE });
		const res = cli(['-C', r.root, 'check', '--json']);
		const out = JSON.parse(res.stdout);
		expect(out.violations).toEqual([
			{
				rule: 'suppression-reason',
				path: 'src/a.ts',
				line: 1,
				message: 'eslint-disable-next-line without a reason',
			},
		]);
		expect(out.stale).toEqual([]);
		expect(out.notes).toEqual([]);
	});
	test('baseline --init → check clean → growth refused → stale → shrink', () => {
		const r = repo({ 'src/a.ts': DISABLE });
		expect(cli(['-C', r.root, 'baseline']).code).toBe(2);
		expect(cli(['-C', r.root, 'baseline', '--init']).code).toBe(0);
		expect(cli(['-C', r.root, 'baseline', '--init']).code).toBe(2);
		expect(cli(['-C', r.root, 'check']).code).toBe(0);

		r.write({ 'src/a.ts': `${DISABLE}${DISABLE}` });
		expect(cli(['-C', r.root, 'check']).code).toBe(1);
		const refused = cli(['-C', r.root, 'baseline']);
		expect(refused.code).toBe(1);
		expect(refused.stdout).toContain('src/a.ts  suppression-reason  1 → 2');
		expect(cli(['-C', r.root, 'baseline', '--allow-grow']).code).toBe(0);
		expect(cli(['-C', r.root, 'check']).code).toBe(0);

		r.write({ 'src/a.ts': 'console.log(1);\n' });
		const stale = cli(['-C', r.root, 'check']);
		expect(stale.code).toBe(1);
		expect(stale.stdout).toContain('baseline 2, now 0');
		expect(cli(['-C', r.root, 'baseline']).code).toBe(0);
		expect(JSON.parse(readFileSync(join(r.root, '.repo-rules-baseline.json'), 'utf8'))).toEqual({
			version: 1,
			rules: {},
		});
		expect(cli(['-C', r.root, 'check']).code).toBe(0);
	});
	test('-C a subdirectory works from the repository root', () => {
		const r = repo({ 'src/deep/a.ts': DISABLE });
		expect(cli(['-C', join(r.root, 'src/deep'), 'check']).stdout).toContain('src/deep/a.ts:1');
	});
	test('diff: exit 1 on removed assertions, 0 with a trailer, skipped on a push', () => {
		const r = repo({ 'a.test.ts': 'expect(1);\nexpect(2);\n' });
		r.git('checkout', '-q', '-b', 'feat');
		r.write({ 'a.test.ts': 'expect(1);\n' });
		r.commit('weaken');
		const red = cli(['-C', r.root, 'diff', '--base', 'main']);
		expect(red.code).toBe(1);
		expect(red.stdout).toContain('a.test.ts  removed-assertions  -1 / +0 assertions');
		r.commit('note', 'Tests-Removed: the second check duplicated the first');
		const ok = cli(['-C', r.root, 'diff', '--base', 'main']);
		expect(ok.code).toBe(0);
		expect(ok.stdout).toBe(
			'note  Tests-Removed: the second check duplicated the first\nrepo-rules diff: 0 violation(s)\n',
		);
		const push = cli(['-C', r.root, 'diff'], { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push' });
		expect(push.code).toBe(0);
		expect(push.stdout).toBe(
			'note  skipped (not a pull request)\nrepo-rules diff: skipped (not a pull request)\n',
		);
	});
	test('errors exit 2 with one line, never a stack trace', () => {
		const r = repo({ '.repo-rules.json': '{"colour": 1}' });
		const badCfg = cli(['-C', r.root, 'check']);
		expect(badCfg.code).toBe(2);
		expect(badCfg.stderr).toBe('repo-rules: .repo-rules.json: unknown field "colour"\n');
		const flag = cli(['-C', repo().root, 'check', '--bogus']);
		expect(flag.code).toBe(2);
		expect(flag.stderr).toContain("Unknown option '--bogus'");
		expect(flag.stderr).toContain(USAGE);
		expect(flag.stderr).not.toContain('    at ');
		expect(cli(['-C', '/', 'check']).code).toBe(2);
		expect(cli(['-C', repo().root, 'diff']).code).toBe(2);
		expect(cli(['-C', repo().root, 'nope']).code).toBe(2);
		expect(cli([]).code).toBe(2);
	});
	test('--help exits 0, --version prints the package version', () => {
		for (const flag of ['--help', '-h']) {
			const res = cli([flag]);
			expect(res.code).toBe(0);
			expect(res.stdout).toBe(`${USAGE}\n`);
		}
		const version = cli(['--version']);
		const pkg = JSON.parse(readFileSync(join(import.meta.dir, '../package.json'), 'utf8'));
		expect(version.code).toBe(0);
		expect(version.stdout).toBe(`${pkg.version}\n`);
	});
	test('no command, or an unknown one, prints usage on stderr and exits 2', () => {
		const bad = repo({ '.repo-rules.json': '{"colour": 1}' });
		for (const args of [
			['-C', bad.root],
			['-C', repo().root, 'nope'],
		]) {
			const res = cli(args);
			expect(res.code).toBe(2);
			expect(res.stderr).toBe(`${USAGE}\n`);
			expect(res.stdout).toBe('');
		}
	});
	test('baseline: refusal and success messages are exact', () => {
		const r = repo({ 'src/a.ts': DISABLE });
		expect(cli(['-C', r.root, 'baseline']).stderr).toBe(
			'repo-rules: no .repo-rules-baseline.json: run repo-rules baseline --init\n',
		);
		expect(cli(['-C', r.root, 'baseline', '--init']).stdout).toBe(
			'repo-rules baseline: wrote .repo-rules-baseline.json (1 entr(ies))\n',
		);
		expect(cli(['-C', r.root, 'baseline', '--init']).stderr).toBe(
			'repo-rules: .repo-rules-baseline.json already exists\n',
		);
		r.write({ 'src/a.ts': `${DISABLE}${DISABLE}` });
		expect(cli(['-C', r.root, 'baseline']).stdout).toBe(
			'src/a.ts  suppression-reason  1 → 2\n' +
				'repo-rules baseline: 1 entr(ies) would grow — fix them or pass --allow-grow\n',
		);
	});
	test('check: a stale entry prints its full line and counts in the summary', () => {
		const r = repo({ 'src/a.ts': DISABLE });
		expect(cli(['-C', r.root, 'baseline', '--init']).code).toBe(0);
		r.write({ 'src/a.ts': 'console.log(1);\n' });
		expect(cli(['-C', r.root, 'check']).stdout).toBe(
			'src/a.ts  suppression-reason  baseline 1, now 0 — stale baseline: run repo-rules baseline\n' +
				'repo-rules: 0 violation(s), 1 stale, 4 rule(s) checked\n',
		);
	});
	test('check --json reports a stale entry with its baseline and actual counts', () => {
		const r = repo({ 'src/a.ts': DISABLE });
		expect(cli(['-C', r.root, 'baseline', '--init']).code).toBe(0);
		r.write({ 'src/a.ts': 'console.log(1);\n' });
		const out = JSON.parse(cli(['-C', r.root, 'check', '--json']).stdout);
		expect(out.violations).toEqual([]);
		expect(out.stale).toEqual([
			{ rule: 'suppression-reason', path: 'src/a.ts', baseline: 1, actual: 0 },
		]);
	});
	test('diff --json carries rule, line 0 and the message; text prints its summary', () => {
		const r = repo({ 'a.test.ts': 'expect(1);\nexpect(2);\n' });
		r.git('checkout', '-q', '-b', 'feat');
		r.write({ 'a.test.ts': 'expect(1);\n' });
		r.commit('weaken');
		const red = cli(['-C', r.root, 'diff', '--base', 'main', '--json']);
		expect(red.code).toBe(1);
		expect(JSON.parse(red.stdout)).toEqual({
			violations: [
				{ rule: 'removed-assertions', path: 'a.test.ts', line: 0, message: '-1 / +0 assertions' },
			],
			stale: [],
			notes: [],
		});
		expect(cli(['-C', r.root, 'diff', '--base', 'main']).stdout).toBe(
			'a.test.ts  removed-assertions  -1 / +0 assertions\n' +
				'hint  intended? add a commit trailer "Tests-Removed: <reason>" in the range\n' +
				'repo-rules diff: 1 violation(s)\n',
		);
	});
	test('check: a file over 800 lines is reported with its count and the limit', () => {
		const r = repo({ 'src/big.ts': lines(801) });
		expect(cli(['-C', r.root, 'check']).stdout).toContain(
			'src/big.ts:801  max-lines  801 lines (limit 800)',
		);
	});
	test('an unexpected error prints internal error on stderr and exits 2', () => {
		const r = repo({ 'src/a.ts': 'x\n' });
		// A dangling baseline symlink: the file reads as absent, the write fails with ENOENT.
		symlinkSync(join(r.root, 'missing-dir', 'b.json'), join(r.root, '.repo-rules-baseline.json'));
		const res = cli(['-C', r.root, 'baseline', '--init']);
		expect(res.code).toBe(2);
		expect(res.stderr.startsWith('repo-rules: internal error: ')).toBe(true);
		expect(res.stderr).toContain('    at ');
	});
	test('a full disk on stdout exits 2 with one stderr line (Linux: /dev/full)', () => {
		const r = repo({ 'src/a.ts': DISABLE });
		const res = spawnSync('sh', ['-c', `node '${CLI}' -C '${r.root}' check > /dev/full`], {
			encoding: 'utf8',
		});
		expect(res.status).toBe(2);
		expect(res.stderr).toMatch(/^repo-rules: ENOSPC[^\n]*\n$/);
		expect(res.stderr).not.toContain('    at ');
	});
	test('diff --json notes: the Tests-Removed reason, and the skip on a push', () => {
		const r = repo({ 'a.test.ts': 'expect(1);\nexpect(2);\n' });
		r.git('checkout', '-q', '-b', 'feat');
		r.write({ 'a.test.ts': 'expect(1);\n' });
		r.commit('weaken');
		r.commit('note', 'Tests-Removed: the second check duplicated the first');
		const ok = cli(['-C', r.root, 'diff', '--base', 'main', '--json']);
		expect(ok.code).toBe(0);
		expect(JSON.parse(ok.stdout)).toEqual({
			violations: [],
			stale: [],
			notes: ['Tests-Removed: the second check duplicated the first'],
		});
		const push = cli(['-C', r.root, 'diff', '--json'], {
			GITHUB_ACTIONS: 'true',
			GITHUB_EVENT_NAME: 'push',
		});
		expect(push.code).toBe(0);
		expect(JSON.parse(push.stdout)).toEqual({
			violations: [],
			stale: [],
			notes: ['skipped (not a pull request)'],
		});
	});
	test('testGlobs from .repo-rules.json replaces the defaults', () => {
		const weaken = (r: ReturnType<typeof repo>, path: string) => {
			r.git('checkout', '-q', '-b', 'feat');
			r.write({ [path]: 'expect(1);\n' });
			r.commit('weaken');
		};
		const files = { '.repo-rules.json': JSON.stringify({ testGlobs: ['**/*.check.ts'] }) };
		const custom = repo({ ...files, 'a.check.ts': 'expect(1);\nexpect(2);\n' });
		weaken(custom, 'a.check.ts');
		const res = cli(['-C', custom.root, 'diff', '--base', 'main']);
		expect(res.code).toBe(1);
		expect(res.stdout).toContain('a.check.ts  removed-assertions  -1 / +0 assertions');
		const dropped = repo({ ...files, 'a.test.ts': 'expect(1);\nexpect(2);\n' });
		weaken(dropped, 'a.test.ts');
		expect(cli(['-C', dropped.root, 'diff', '--base', 'main']).code).toBe(0);
	});
	test('the testGlobs list in the README is the default list', () => {
		const readme = readFileSync(join(import.meta.dir, '../README.md'), 'utf8');
		const block = /```json\n([^`]*"testGlobs"[^`]*)```/.exec(readme);
		expect(block).not.toBeNull();
		expect(JSON.parse(block![1]!).testGlobs).toEqual(DEFAULT_TEST_GLOBS);
	});
	test('a red diff names the way out; a clean one does not', () => {
		const r = repo({ 'a.test.ts': 'expect(1);\nexpect(2);\n' });
		r.git('checkout', '-q', '-b', 'feat');
		r.write({ 'a.test.ts': 'expect(1);\n' });
		r.commit('weaken');
		const red = cli(['-C', r.root, 'diff', '--base', 'main']);
		expect(red.stdout).toBe(
			'a.test.ts  removed-assertions  -1 / +0 assertions\n' +
				'hint  intended? add a commit trailer "Tests-Removed: <reason>" in the range\n' +
				'repo-rules diff: 1 violation(s)\n',
		);
		expect(cli(['-C', r.root, 'diff', '--base', 'main', '--json']).stdout).not.toContain('hint');
		r.commit('note', 'Tests-Removed: the second check duplicated the first');
		expect(cli(['-C', r.root, 'diff', '--base', 'main']).stdout).not.toContain('Tests-Removed: <');
	});
	test('check --help prints usage and exits 0, even with violations', () => {
		const r = repo({ 'src/a.ts': DISABLE });
		const res = cli(['-C', r.root, 'check', '--help']);
		expect(res.code).toBe(0);
		expect(res.stdout).toBe(`${USAGE}\n`);
	});
	test('the bin has a node shebang and runs without bun', () => {
		const src = readFileSync(join(import.meta.dir, 'cli.mjs'), 'utf8');
		expect(src.startsWith('#!/usr/bin/env node\n')).toBe(true);
		expect(existsSync(join(import.meta.dir, 'main.mjs'))).toBe(true);
	});

	const FILE = '.repo-rules-baseline.json';
	const read = (root: string): string => readFileSync(join(root, FILE), 'utf8');
	const SILENT = { code: 0, stdout: '', stderr: '' };

	test('baseline --drop-fixed lowers what is fixed and records neither growth nor new violations', () => {
		const r = repo({
			'src/gone.ts': DISABLE,
			'src/shrunk.ts': `${DISABLE}${DISABLE}`,
			'src/grown.ts': DISABLE,
		});
		expect(cli(['-C', r.root, 'baseline', '--init']).code).toBe(0);
		r.write({
			'src/gone.ts': 'console.log(1);\n',
			'src/shrunk.ts': DISABLE,
			'src/grown.ts': `${DISABLE}${DISABLE}`,
			'src/new.ts': DISABLE,
		});
		r.git('add', '-A');
		const before = JSON.parse(cli(['-C', r.root, 'check', '--json']).stdout);
		expect(before.stale).toHaveLength(2);
		expect(before.violations).toHaveLength(3);

		expect(cli(['-C', r.root, 'baseline', '--drop-fixed'])).toStrictEqual({
			code: 0,
			stdout: `repo-rules baseline: lowered 2 entr(ies) in ${FILE}\n`,
			stderr: '',
		});
		expect(read(r.root)).toBe(
			'{\n  "version": 1,\n  "rules": {\n    "suppression-reason": {\n' +
				'      "src/grown.ts": 1,\n      "src/shrunk.ts": 1\n    }\n  }\n}\n',
		);
		const after = cli(['-C', r.root, 'check', '--json']);
		expect(after.code).toBe(1);
		expect(JSON.parse(after.stdout)).toStrictEqual({ ...before, stale: [] });
	});

	test('baseline --drop-fixed with nothing to lower writes nothing and prints nothing', () => {
		// Four spaces and paths out of alphabetical order: any rewrite would change the bytes.
		const hand =
			'{\n    "version": 1,\n    "rules": {\n        "suppression-reason": {\n' +
			'            "src/z.ts": 1,\n            "src/a.ts": 1\n        }\n    }\n}\n';
		const r = repo({
			'src/z.ts': DISABLE,
			'src/a.ts': `${DISABLE}${DISABLE}`,
			'src/new.ts': DISABLE,
			[FILE]: hand,
		});
		expect(cli(['-C', r.root, 'baseline', '--drop-fixed'])).toStrictEqual(SILENT);
		expect(read(r.root)).toBe(hand);
	});

	test('baseline --drop-fixed without a baseline file creates none', () => {
		const r = repo({ 'src/a.ts': DISABLE });
		expect(cli(['-C', r.root, 'baseline', '--drop-fixed'])).toStrictEqual(SILENT);
		expect(existsSync(join(r.root, FILE))).toBe(false);
	});

	test('baseline --drop-fixed drops the entries of files that are gone', () => {
		const r = repo({ 'src/a.ts': DISABLE, 'src/b.ts': DISABLE, 'src/c.ts': DISABLE });
		expect(cli(['-C', r.root, 'baseline', '--init']).code).toBe(0);
		r.git('rm', '-q', 'src/a.ts'); // removed from the index too
		rmSync(join(r.root, 'src/b.ts')); // tracked, missing on disk
		renameSync(join(r.root, 'src/c.ts'), join(r.root, 'src/d.ts')); // the new path is not tracked
		expect(cli(['-C', r.root, 'baseline', '--drop-fixed']).stdout).toBe(
			`repo-rules baseline: lowered 3 entr(ies) in ${FILE}\n`,
		);
		expect(read(r.root)).toBe('{\n  "version": 1,\n  "rules": {}\n}\n');
	});

	test('baseline --drop-fixed leaves a baseline that does not parse alone, exit 2', () => {
		const r = repo({ 'src/a.ts': DISABLE, [FILE]: '{ not json' });
		const res = cli(['-C', r.root, 'baseline', '--drop-fixed']);
		expect(res.code).toBe(2);
		expect(res.stdout).toBe('');
		expect(res.stderr).toStartWith(`repo-rules: ${FILE}: not JSON (`);
		expect(read(r.root)).toBe('{ not json');
	});

	test.each(['--init', '--allow-grow'])('baseline --drop-fixed does not go with %s', (flag) => {
		const stale = repo({ 'src/a.ts': DISABLE });
		expect(cli(['-C', stale.root, 'baseline', '--init']).code).toBe(0);
		const recorded = read(stale.root);
		stale.write({ 'src/a.ts': 'console.log(1);\n' });
		const none = repo({ 'src/a.ts': DISABLE });
		for (const r of [stale, none]) {
			expect(cli(['-C', r.root, 'baseline', '--drop-fixed', flag])).toStrictEqual({
				code: 2,
				stdout: '',
				stderr: 'repo-rules: --drop-fixed does not go with --init or --allow-grow\n',
			});
		}
		expect(read(stale.root)).toBe(recorded);
		expect(existsSync(join(none.root, FILE))).toBe(false);
	});
});
