import { rmSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { shellcheckArgv, shellcheckTool } from './guardrails-shellcheck.ts';
import type { GuardrailRun } from './guardrails-tool.ts';
import { gitRepo, isolateGitConfig } from './testkit.ts';
import { cleanMade, keyOf, OK, parts, ROOT_PINS, rowKey, walk, walkReal } from './testkit-walk.ts';

afterAll(cleanMade);

// Вывод пробы, который разбирает запись: версия 1.2.3, как у пинов `walk`.
const PROBES = {
	shellcheck: 'ShellCheck - shell script analysis tool\nversion: 1.2.3\nlicense: GPL\n',
};
const GIT = 'git ls-files -z';
const FIND = rowKey('proto', ['bin', 'shellcheck']);
const PROBE = rowKey('/bin/shellcheck', shellcheckTool.binary.versionArgv);
const runKey = (set: string[]): string => rowKey('/bin/shellcheck', shellcheckArgv(set));
const tracked = (...paths: string[]): GuardrailRun => OK(paths.map((p) => `${p}\0`).join(''));
const toolsOf = (out: Parameters<typeof parts>[0]) => parts(out).tools;
const CLEAN = [{ name: 'shellcheck', part: { version: '1.2.3', files: 1, violations: [] } }];
const json = (...lines: number[]): GuardrailRun => ({
	code: lines.length > 0 ? 1 : 0,
	err: '',
	out: JSON.stringify({
		comments: lines.map((line) => ({
			file: 'a.sh',
			line,
			endLine: line,
			column: 1,
			endColumn: 2,
			level: 'warning',
			code: 2086,
			message: `quote at ${line}`,
			fix: null,
		})),
	}),
});

describe('shellcheck: запуск через обход', () => {
	test('журнал — только свои вызовы; запуск в корне, находка разобрана', () => {
		walk(
			{
				files: { 'a.sh': 'echo $x\n', 'notes.md': '# n\n' },
				tools: [shellcheckTool],
				probes: PROBES,
				rows: { [runKey(['a.sh'])]: json(3) },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([
					{
						name: 'shellcheck',
						part: {
							version: '1.2.3',
							files: 1,
							violations: [
								{
									tool: 'shellcheck',
									rule: 'SC2086',
									path: 'a.sh',
									line: 3,
									message: 'quote at 3',
								},
							],
						},
					},
				]);
				expect(calls.map(keyOf)).toStrictEqual([
					GIT,
					FIND,
					PROBE,
					'/bin/shellcheck -f json1 -- a.sh',
				]);
				// place root: cwd не задан, порт запускает в корне репозитория.
				expect(calls.at(-1)?.cwd).toBeUndefined();
			},
		);
	});

	test('код 2 — часть недоступна с первой строкой stderr', () => {
		walk(
			{
				files: { 'a.sh': 'echo\n' },
				tools: [shellcheckTool],
				probes: PROBES,
				rows: {
					[runKey(['a.sh'])]: {
						code: 2,
						out: '',
						err: 'a.sh: openBinaryFile: does not exist\nmore\n',
					},
				},
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{
						name: 'shellcheck',
						part: { unavailable: 'a.sh: openBinaryFile: does not exist' },
					},
				]);
			},
		);
	});

	test('скрипт без расширения с шебангом считается, без шебанга — нет', () => {
		walk(
			{
				files: { 'bin/run': '#!/usr/bin/env bash\necho\n', 'bin/data': 'plain\n' },
				tools: [shellcheckTool],
				probes: PROBES,
				rows: { [runKey(['bin/run'])]: json() },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual(CLEAN);
				expect(calls.at(-1)).toMatchObject({
					cmd: '/bin/shellcheck',
					argv: ['-f', 'json1', '--', 'bin/run'],
				});
			},
		);
	});

	test('отслеживаемый скрипт, которого нет на диске, не уходит', () => {
		walk(
			{
				files: { 'a.sh': 'echo\n' },
				tools: [shellcheckTool],
				probes: PROBES,
				rows: { [GIT]: tracked('a.sh', 'gone.sh'), [runKey(['a.sh'])]: json() },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual(CLEAN);
				expect(calls.map(keyOf)).toStrictEqual([
					GIT,
					FIND,
					PROBE,
					'/bin/shellcheck -f json1 -- a.sh',
				]);
			},
		);
	});

	test('SHELLCHECK_OPTS прогона не доходит до запусков', () => {
		walk(
			{
				files: { 'a.sh': 'echo\n' },
				tools: [shellcheckTool],
				probes: PROBES,
				env: { SHELLCHECK_OPTS: '-x', KEEP: 'kept' },
				rows: { [runKey(['a.sh'])]: json() },
			},
			({ out, calls, tmp, env }) => {
				expect(env.SHELLCHECK_OPTS).toBe('-x');
				expect(toolsOf(out)).toStrictEqual(CLEAN);
				expect(calls.map(keyOf)).toStrictEqual([
					GIT,
					FIND,
					PROBE,
					'/bin/shellcheck -f json1 -- a.sh',
				]);
				expect(calls.map((c) => c.env)).toStrictEqual(
					calls.map(() => ({ TMPDIR: tmp, KEEP: 'kept' })),
				);
			},
		);
	});
});

describe('настоящий shellcheck', () => {
	const TIMEOUT = 30_000;
	const BASH_SCRIPT = [
		'#!/bin/bash',
		'for f in $(ls ./*.txt); do echo "$f"; done',
		'arr=(a b); echo $arr',
		'echo $1',
		'echo "`date`"',
		'',
	].join('\n');
	const dirs: string[] = [];
	let restoreGit = (): void => {};
	beforeAll(() => {
		restoreGit = isolateGitConfig();
	});
	afterAll(() => {
		restoreGit();
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	// Обход [shellcheck] на закоммиченных файлах; корень после обхода пуст.
	function check(files: Record<string, string>, env?: Record<string, string>) {
		const { dir, remote } = gitRepo(files);
		dirs.push(dir, remote);
		const { out, leftovers, runs } = walkReal(
			[shellcheckTool],
			dir,
			env === undefined ? {} : { env },
		);
		expect(leftovers).toStrictEqual([]);
		const tools = toolsOf(out);
		expect(tools.map((t) => t.name)).toStrictEqual(['shellcheck']);
		return { part: tools[0]?.part, runs };
	}
	// Часть прочитана настоящим shellcheck пина корня по всему набору; находки — правило, путь, строка.
	function hits(part: ReturnType<typeof check>['part'], files: number) {
		if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
		const pin = ROOT_PINS.shellcheck;
		if (pin === undefined) throw new Error('.prototools корня без пина shellcheck');
		expect([part.version, part.files]).toStrictEqual([pin, files]);
		return part.violations.map(({ rule, path, line }) => ({ rule, path, line }));
	}
	const shellcheckRun = (runs: ReturnType<typeof check>['runs']) =>
		runs.find((r) => r.argv[0] === '-f');

	test(
		'error и warning, info и style молчат',
		() => {
			const { part, runs } = check({ 'x.sh': BASH_SCRIPT });
			expect(hits(part, 1)).toStrictEqual([
				{ rule: 'SC2045', path: 'x.sh', line: 2 },
				{ rule: 'SC2128', path: 'x.sh', line: 3 },
			]);
			const r = shellcheckRun(runs);
			expect(r?.code).toBe(1);
			expect(r?.err).toBe('');
		},
		TIMEOUT,
	);

	test(
		'.shellcheckrc и директива действуют',
		() => {
			const x = BASH_SCRIPT.replace('for f', '# shellcheck disable=SC2045\nfor f');
			const { part, runs } = check({ 'x.sh': x, '.shellcheckrc': 'disable=SC2128\n' });
			expect(hits(part, 1)).toStrictEqual([]);
			// Код 1: info и style (SC2086, SC2006) остались, ниже порога разбора; находок нет.
			expect(shellcheckRun(runs)?.code).toBe(1);
		},
		TIMEOUT,
	);

	test(
		'файл без расширения и имя с пробелом',
		() => {
			const { part } = check({
				'bin/run': '#!/bin/sh -e\na=(x); echo "$a"\n',
				'with space': '#!/bin/bash\narr=(a b); echo $arr\n',
			});
			const rows = hits(part, 2);
			// bin/run — диалект sh из шебанга: SC3030 (массивы в sh); SC2128 на тех же строках — тоже находка.
			expect(rows.filter((r) => r.path === 'bin/run').map((r) => r.rule)).toContain('SC3030');
			expect(rows.filter((r) => r.path === 'with space')).toStrictEqual([
				{ rule: 'SC2128', path: 'with space', line: 2 },
			]);
		},
		TIMEOUT,
	);

	test(
		'файл с именем флага в корне проверяется',
		() => {
			const { part } = check({ '-x': '#!/bin/bash\ncd dir\n' });
			expect(hits(part, 1)).toStrictEqual([{ rule: 'SC2164', path: '-x', line: 2 }]);
		},
		TIMEOUT,
	);

	test(
		'source без -x — info, не находка',
		() => {
			const { part } = check({
				'a.sh': '#!/bin/bash\nsource ./other.sh\n',
				'other.sh': '#!/bin/bash\ntrue\n',
			});
			expect(hits(part, 2)).toStrictEqual([]);
		},
		TIMEOUT,
	);

	test(
		'SHELLCHECK_OPTS прогона не гасит находки: поправка записи срезает переменную',
		() => {
			// -S error спрятал бы warning SC2128, если бы переменная дошла до запуска.
			const { part } = check({ 'x.sh': BASH_SCRIPT }, { SHELLCHECK_OPTS: '-S error' });
			expect(hits(part, 1).map((r) => r.rule)).toStrictEqual(['SC2045', 'SC2128']);
		},
		TIMEOUT,
	);
});
