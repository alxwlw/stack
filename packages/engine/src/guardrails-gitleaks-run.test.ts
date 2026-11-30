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
// Сбой mkdtemp под /nonexistent: суффикс каталога случайный, остальное — текст целиком.
const copyFailure = {
	unavailable: expect.stringMatching(
		/^copy: ENOENT: no such file or directory, mkdtemp '\/nonexistent\/stack-gitleaks-[A-Za-z0-9]{6}'$/,
	),
};

describe('gitleaks: запуск через обход, файлы', () => {
	test('журнал — только свои вызовы; шаг коммитов при локальном прогоне — skipped', () => {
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

	test('копия отслеживаемых файлов в корне прогона; неотслеживаемый .env в неё не попадает, после прогона её нет', () => {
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

	test('код 3 с находкой — нарушение gitleaks, files по числу скопированных', () => {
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

	test('пустой Description — сообщение secret detected', () => {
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

	test('отслеживаемых файлов нет — часть и шаг skipped, пины не читаются, зовётся один git', () => {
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

	test('причина gitleaks по файлам: путь копии — путь репозитория, голый каталог — точка', () => {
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

	test('порт бросил посреди скана — исключение выходит, каталог копии удалён', () => {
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

describe('gitleaks: запуск через обход, шаг коммитов', () => {
	// Сторона шага при недоступной первой части: по одному случаю на причину; merge-base не зовётся.
	const unavailableCases: {
		name: string;
		over: Partial<Setup>;
		part: ToolPart<string>;
		calls: string[];
	}[] = [
		{
			name: 'разбор: FTL в stderr',
			over: {
				rows: {
					[DIR]: { code: 1, out: '', err: '12:00AM FTL unable to load gitleaks config\n' },
				},
			},
			part: { unavailable: 'FTL unable to load gitleaks config' },
			calls: [GIT, FIND, PROBE, DIR],
		},
		{
			name: 'нет пина gitleaks',
			over: { pins: [] },
			part: { unavailable: '.prototools has no gitleaks pin' },
			calls: [GIT],
		},
		{
			name: 'сбой копии (TMPDIR)',
			over: { env: { TMPDIR: '/nonexistent' } },
			part: copyFailure,
			calls: [GIT, FIND, PROBE],
		},
	];
	test.each(unavailableCases)(
		'часть недоступна ($name) — шаг skipped, merge-base не зовётся',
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

	test('нет .prototools — часть недоступна, шаг skipped, поиска и пробы нет, вызов один (git)', () => {
		const dir = repoDir(sources('README.txt'));
		made.push(dir);
		// Строки поиска, пробы и скана в таблице есть: вызов был бы возможен.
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
		['конфиг в наборе', ['README.txt', '.gitleaks.toml'], true],
		['конфига нет', ['README.txt'], false],
	] as const)('PR: gitleaks git в каталоге копии, как dir — %s', (_name, paths, withConfig) => {
		const leak = finding({ StartLine: 3, File: 'leak.ts', Commit: 'f'.repeat(40) }, 'f'.repeat(40));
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
				// merge-base идёт в корне репозитория, оба запуска gitleaks — в одной и той же копии.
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
	});

	test('--base при push: merge-base от него, копия одна и удаляется после обоих запусков', () => {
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
						// Копия ещё жива, пока идёт второй запуск.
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

	test('merge-base упал — шаг недоступен с причиной, gitleaks git не зовётся', () => {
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

	test('gitleaks git: ERR в stderr — шаг недоступен, часть файлов цела', () => {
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

	test('причина gitleaks по коммитам: путь копии — путь репозитория, голый каталог — точка', () => {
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
		['локальный прогон без --base', NO_BASE],
		['push, не pull request', { skipped: 'not a pull request' }],
	] as const)('%s — шаг skipped с той же причиной, второго запуска нет', (_name, prBase) => {
		walk(
			{ files: sources('README.txt'), tools: [gitleaksTool], prBase, rows: { [DIR]: OK() } },
			({ out, calls }) => {
				expect(stepsOf(out)).toStrictEqual([{ label: 'gitleaks commits', part: prBase }]);
				expect(calls.map(keyOf)).toStrictEqual([GIT, FIND, PROBE, DIR]);
			},
		);
	});

	test('база PR недоступна — шаг недоступен с той же причиной, merge-base не зовётся', () => {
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
