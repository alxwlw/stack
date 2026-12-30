import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import {
	gitleaksDirArgv,
	gitleaksGitArgv,
	gitleaksTool,
	mergeBaseArgv,
} from './guardrails-gitleaks.ts';
import type { GuardrailRun } from './guardrails-tool.ts';
import { type ToolPart, walkGuardrails } from './guardrails-walk.ts';
import { fakeGuardrailRunner, repoDir, withTmpRoot } from './testkit.ts';
import { cleanMade, keyOf, made, OK, parts, rowKey, type Setup, walk } from './testkit-walk.ts';

afterAll(cleanMade);

const RULE = 'eth-private-key-no-prefix';
const DESCRIPTION = 'Ethereum private key (32 bytes hex, with or without 0x prefix)';
const SHA = 'ab'.repeat(20);
const RANGE = `${SHA}..HEAD`;
const HEADING = `${SHA.slice(0, 12)}..HEAD`;
const GIT = 'git ls-files -z';
const FIND = rowKey('proto', ['bin', 'gitleaks']);
const PROBE = rowKey('/bin/gitleaks', gitleaksTool.binary.versionArgv);
const DIR = rowKey('/bin/gitleaks', gitleaksDirArgv());
const MB = rowKey('git', mergeBaseArgv('origin/main'));
const gitRun = (root: string, withConfig = false): string =>
	rowKey('/bin/gitleaks', gitleaksGitArgv(root, RANGE, withConfig));
const NO_FILES = { skipped: 'no files' } as const;
const NO_BASE = { skipped: 'no --base outside GitHub Actions' } as const;
const CLEAN = { version: '1.2.3', files: 1, violations: [] };
const tracked = (...paths: string[]): GuardrailRun => OK(paths.map((p) => `${p}\0`).join(''));
const sources = (...paths: string[]): Record<string, string> =>
	Object.fromEntries(paths.map((p) => [p, 'x\n']));
const finding = (over: Record<string, unknown> = {}, commit = ''): string =>
	JSON.stringify([
		{
			RuleID: RULE,
			Description: DESCRIPTION,
			StartLine: 2,
			File: 'README.txt',
			Commit: commit,
			Secret: 'REDACTED',
			Match: 'REDACTED',
			...over,
		},
	]);
const toolsOf = (out: Parameters<typeof parts>[0]) => parts(out).tools;
const stepsOf = (out: Parameters<typeof parts>[0]) => parts(out).steps;
// mkdtemp fails under /nonexistent: the directory suffix is random, the rest is the whole text.
const copyFailure = {
	unavailable: expect.stringMatching(
		/^copy: ENOENT: no such file or directory, mkdtemp '\/nonexistent\/stack-gitleaks-[A-Za-z0-9]{6}'$/,
	),
};

describe('gitleaks: run through the walk, files', () => {
	test('the journal holds only its own calls; the commit step is skipped on a local run', () => {
		walk(
			{
				files: sources('README.txt'),
				tools: [gitleaksTool],
				prBase: NO_BASE,
				rows: { [DIR]: OK() },
			},
			({ out, calls }) => {
				expect(calls.map(keyOf)).toStrictEqual([GIT, 'proto bin gitleaks', PROBE, DIR]);
				expect(toolsOf(out)).toStrictEqual([{ name: 'gitleaks', part: CLEAN }]);
				expect(stepsOf(out)).toStrictEqual([{ label: 'gitleaks commits', part: NO_BASE }]);
			},
		);
	});

	test('tracked files are copied to the run root; an untracked .env does not get in, the copy is gone after the run', () => {
		let seen: { cwd: string | undefined; listing: string[] } | undefined;
		walk(
			{
				files: { 'README.txt': '# acme\n', '.env': 'untracked\n' },
				tools: [gitleaksTool],
				prBase: NO_BASE,
				rows: {
					[GIT]: tracked('README.txt'),
					[DIR]: (cwd) => {
						seen = { cwd, listing: cwd === undefined ? [] : readdirSync(cwd) };
						return OK();
					},
				},
			},
			({ out, tmp, dir }) => {
				expect(toolsOf(out)).toStrictEqual([{ name: 'gitleaks', part: CLEAN }]);
				expect(seen?.cwd).not.toBe(dir);
				expect(seen?.cwd?.startsWith(join(tmp, 'stack-gitleaks-'))).toBe(true);
				expect(seen?.listing).toStrictEqual(['README.txt']);
				expect(readdirSync(tmp)).toStrictEqual([]);
			},
		);
	});

	test('code 3 with a finding is a gitleaks violation, files equals the number copied', () => {
		walk(
			{
				files: sources('README.txt', 'a.txt'),
				tools: [gitleaksTool],
				prBase: NO_BASE,
				rows: { [DIR]: { code: 3, out: finding(), err: '' } },
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{
						name: 'gitleaks',
						part: {
							version: '1.2.3',
							files: 2,
							violations: [
								{ tool: 'gitleaks', rule: RULE, path: 'README.txt', line: 2, message: DESCRIPTION },
							],
						},
					},
				]);
			},
		);
	});

	test('an empty Description gives the message secret detected', () => {
		walk(
			{
				files: sources('README.txt'),
				tools: [gitleaksTool],
				prBase: NO_BASE,
				rows: { [DIR]: { code: 3, out: finding({ Description: '' }), err: '' } },
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{
						name: 'gitleaks',
						part: {
							version: '1.2.3',
							files: 1,
							violations: [
								{
									tool: 'gitleaks',
									rule: RULE,
									path: 'README.txt',
									line: 2,
									message: 'secret detected',
								},
							],
						},
					},
				]);
			},
		);
	});

	test('no tracked files: part and step are skipped, pins are not read, only one git call', () => {
		walk(
			{
				files: {},
				tools: [gitleaksTool],
				prBase: { base: 'origin/main' },
				rows: { [GIT]: OK('') },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([{ name: 'gitleaks', part: NO_FILES }]);
				expect(stepsOf(out)).toStrictEqual([{ label: 'gitleaks commits', part: NO_FILES }]);
				expect(calls.map(keyOf)).toStrictEqual([GIT]);
			},
		);
	});

	test('gitleaks reason for files: the copy path becomes the repo path, the bare directory becomes a dot', () => {
		walk(
			{
				files: sources('README.txt'),
				tools: [gitleaksTool],
				prBase: NO_BASE,
				rows: { [DIR]: (c) => ({ code: 1, out: '', err: `boom ${c}/x in ${c}\n` }) },
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'gitleaks', part: { unavailable: 'boom x in .' } },
				]);
			},
		);
	});

	test('the port throws mid-scan: the exception propagates, the copy directory is removed', () => {
		let cwd: string | undefined;
		withTmpRoot((mine) => {
			expect(() =>
				walk(
					{
						files: sources('README.txt'),
						tools: [gitleaksTool],
						prBase: NO_BASE,
						env: { TMPDIR: mine },
						rows: {
							[DIR]: (c) => {
								cwd = c;
								throw new Error('boom');
							},
						},
					},
					() => {},
				),
			).toThrow('boom');
			expect(cwd?.startsWith(join(mine, 'stack-gitleaks-'))).toBe(true);
			expect(readdirSync(mine)).toStrictEqual([]);
		});
	});
});

describe('gitleaks: run through the walk, commit step', () => {
	// The step side when the first part is unavailable: one case per reason; merge-base is not called.
	const unavailableCases: {
		name: string;
		over: Partial<Setup>;
		part: ToolPart<string>;
		calls: string[];
	}[] = [
		{
			name: 'parse: FTL in stderr',
			over: {
				rows: {
					[DIR]: { code: 1, out: '', err: '12:00AM FTL unable to load gitleaks config\n' },
				},
			},
			part: { unavailable: 'FTL unable to load gitleaks config' },
			calls: [GIT, FIND, PROBE, DIR],
		},
		{
			name: 'no gitleaks pin',
			over: { pins: [] },
			part: { unavailable: '.prototools has no gitleaks pin' },
			calls: [GIT],
		},
		{
			name: 'copy failure (TMPDIR)',
			over: { env: { TMPDIR: '/nonexistent' } },
			part: copyFailure,
			calls: [GIT, FIND, PROBE],
		},
	];
	test.each(unavailableCases)(
		'part unavailable ($name): the step is skipped, merge-base is not called',
		({ over, part, calls }) => {
			walk(
				{
					files: sources('README.txt'),
					tools: [gitleaksTool],
					prBase: { base: 'origin/main' },
					...over,
				},
				({ out, calls: seen, tmp }) => {
					expect(toolsOf(out)).toStrictEqual([{ name: 'gitleaks', part }]);
					expect(stepsOf(out)).toStrictEqual([
						{ label: 'gitleaks commits', part: { skipped: 'gitleaks unavailable' } },
					]);
					expect(seen.map(keyOf)).toStrictEqual(calls);
					expect(readdirSync(tmp)).toStrictEqual([]);
				},
			);
		},
	);

	test('no .prototools: part unavailable, step skipped, no lookup and no probe, one call (git)', () => {
		const dir = repoDir(sources('README.txt'));
		made.push(dir);
		// The table has rows for lookup, probe and scan: a call would be possible.
		const fake = fakeGuardrailRunner({
			[GIT]: tracked('README.txt'),
			[FIND]: OK('/bin/gitleaks\n'),
			[PROBE]: OK('1.2.3\n'),
			[DIR]: OK('[]'),
		});
		withTmpRoot((tmp) => {
			const out = walkGuardrails([gitleaksTool], {
				repoRoot: dir,
				prototools: undefined,
				port: { run: fake.run, env: { TMPDIR: tmp } },
				prBase: { base: 'origin/main' },
			});
			expect(toolsOf(out)).toStrictEqual([
				{ name: 'gitleaks', part: { unavailable: '.prototools is missing' } },
			]);
			expect(stepsOf(out)).toStrictEqual([
				{ label: 'gitleaks commits', part: { skipped: 'gitleaks unavailable' } },
			]);
			expect(fake.calls.map(keyOf)).toStrictEqual([GIT]);
			expect(readdirSync(tmp)).toStrictEqual([]);
		});
	});

	test.each([
		['config in the set', ['README.txt', '.gitleaks.toml'], true],
		['no config', ['README.txt'], false],
	] as const)(
		'PR: gitleaks git runs in the copy directory, like dir — %s',
		(_name, paths, withConfig) => {
			const leak = finding(
				{ StartLine: 3, File: 'leak.ts', Commit: 'f'.repeat(40) },
				'f'.repeat(40),
			);
			let existed = false;
			walk(
				{
					files: sources(...paths),
					tools: [gitleaksTool],
					prBase: { base: 'origin/main' },
					rows: (dir) => ({
						[MB]: OK(`${SHA}\n`),
						[gitRun(dir, withConfig)]: (cwd) => {
							existed = cwd !== undefined && existsSync(join(cwd, 'README.txt'));
							return { code: 3, out: leak, err: '' };
						},
						[DIR]: OK(),
					}),
				},
				({ out, calls, tmp, dir }) => {
					expect(calls.map(keyOf)).toStrictEqual([
						GIT,
						FIND,
						PROBE,
						DIR,
						MB,
						gitRun(dir, withConfig),
					]);
					expect(stepsOf(out)).toStrictEqual([
						{
							label: 'gitleaks commits',
							part: {
								heading: HEADING,
								violations: [
									{
										tool: 'gitleaks',
										rule: RULE,
										path: 'leak.ts',
										line: 3,
										message: `${DESCRIPTION} (commit ${'f'.repeat(12)})`,
									},
								],
							},
						},
					]);
					// merge-base runs in the repo root, both gitleaks launches in the same copy.
					const [, , , dirCall, mbCall, gitCall] = calls;
					expect(mbCall?.cwd).toBe(dir);
					expect(dirCall?.cwd?.startsWith(join(tmp, 'stack-gitleaks-'))).toBe(true);
					expect(gitCall?.cwd).toBe(dirCall?.cwd);
					expect(gitCall?.cwd).not.toBe(dir);
					expect(gitCall?.argv.includes('--config')).toBe(withConfig);
					expect(existed).toBe(true);
					expect(readdirSync(tmp)).toStrictEqual([]);
				},
			);
		},
	);

	test('--base on push: merge-base from it, one copy, removed after both launches', () => {
		const MB_DEV = rowKey('git', mergeBaseArgv('origin/dev'));
		const seen: (string | undefined)[] = [];
		walk(
			{
				files: sources('README.txt'),
				tools: [gitleaksTool],
				prBase: { base: 'origin/dev' },
				rows: (dir) => ({
					[DIR]: (cwd) => {
						seen.push(cwd);
						return OK();
					},
					[MB_DEV]: OK(`${SHA}\n`),
					[gitRun(dir)]: (cwd) => {
						seen.push(cwd);
						// The copy is still alive while the second launch runs.
						expect(existsSync(join(cwd ?? dir, 'README.txt'))).toBe(true);
						return OK();
					},
				}),
			},
			({ out, tmp, dir }) => {
				expect(stepsOf(out)).toStrictEqual([
					{ label: 'gitleaks commits', part: { heading: HEADING, violations: [] } },
				]);
				expect(seen).toHaveLength(2);
				expect(seen[1]).toBe(seen[0]);
				expect(seen[0]).not.toBe(dir);
				expect(readdirSync(tmp)).toStrictEqual([]);
			},
		);
	});

	test('merge-base fails: the step is unavailable with the reason, gitleaks git is not called', () => {
		walk(
			{
				files: sources('README.txt'),
				tools: [gitleaksTool],
				prBase: { base: 'origin/main' },
				rows: {
					[DIR]: OK(),
					[MB]: { code: 128, out: '', err: 'fatal: Not a valid object name origin/main\n' },
				},
			},
			({ out, calls }) => {
				expect(stepsOf(out)).toStrictEqual([
					{
						label: 'gitleaks commits',
						part: {
							unavailable:
								'git merge-base origin/main HEAD: fatal: Not a valid object name origin/main',
						},
					},
				]);
				expect(calls.map(keyOf)).toStrictEqual([GIT, FIND, PROBE, DIR, MB]);
			},
		);
	});

	test('gitleaks git: ERR in stderr makes the step unavailable, the files part is intact', () => {
		walk(
			{
				files: sources('README.txt'),
				tools: [gitleaksTool],
				prBase: { base: 'origin/main' },
				rows: (dir) => ({
					[DIR]: OK(),
					[MB]: OK(`${SHA}\n`),
					[gitRun(dir)]: { code: 0, out: '[]', err: '12:00AM ERR [git] fatal: boom\n' },
				}),
			},
			({ out }) => {
				expect(stepsOf(out)).toStrictEqual([
					{ label: 'gitleaks commits', part: { unavailable: 'ERR [git] fatal: boom' } },
				]);
				expect(toolsOf(out)).toStrictEqual([{ name: 'gitleaks', part: CLEAN }]);
			},
		);
	});

	test('gitleaks reason for commits: the copy path becomes the repo path, the bare directory becomes a dot', () => {
		walk(
			{
				files: sources('README.txt'),
				tools: [gitleaksTool],
				prBase: { base: 'origin/main' },
				rows: (dir) => ({
					[DIR]: OK(),
					[MB]: OK(`${SHA}\n`),
					[gitRun(dir)]: (c) => ({ code: 1, out: '', err: `boom ${c}/x in ${c}\n` }),
				}),
			},
			({ out }) => {
				expect(stepsOf(out)).toStrictEqual([
					{ label: 'gitleaks commits', part: { unavailable: 'boom x in .' } },
				]);
			},
		);
	});

	test.each([
		['local run without --base', NO_BASE],
		['push, not a pull request', { skipped: 'not a pull request' }],
	] as const)('%s: the step is skipped with the same reason, no second launch', (_name, prBase) => {
		walk(
			{ files: sources('README.txt'), tools: [gitleaksTool], prBase, rows: { [DIR]: OK() } },
			({ out, calls }) => {
				expect(stepsOf(out)).toStrictEqual([{ label: 'gitleaks commits', part: prBase }]);
				expect(calls.map(keyOf)).toStrictEqual([GIT, FIND, PROBE, DIR]);
			},
		);
	});

	test('unavailable PR base: the step is unavailable with the same reason, merge-base is not called', () => {
		const reason = 'GITHUB_BASE_REF is empty in a pull_request job';
		walk(
			{
				files: sources('README.txt'),
				tools: [gitleaksTool],
				prBase: { unavailable: reason },
				rows: { [DIR]: OK() },
			},
			({ out, calls }) => {
				expect(stepsOf(out)).toStrictEqual([
					{ label: 'gitleaks commits', part: { unavailable: reason } },
				]);
				expect(calls.map(keyOf)).toStrictEqual([GIT, FIND, PROBE, DIR]);
			},
		);
	});
});
