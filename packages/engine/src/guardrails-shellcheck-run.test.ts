import { rmSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { shellcheckArgv, shellcheckTool } from './guardrails-shellcheck.ts';
import type { GuardrailRun } from './guardrails-tool.ts';
import { gitRepo, isolateGitConfig } from './testkit.ts';
import {
	cleanMade,
	keyOf,
	OK,
	parts,
	ROOT_PINS,
	rowKey,
	shellcheckJson,
	walk,
	walkReal,
} from './testkit-walk.ts';

afterAll(cleanMade);

// Probe output that the entry parses: version 1.2.3, as in the pins of `walk`.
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

describe('shellcheck: run through the walk', () => {
	test('the journal holds only its own calls; the launch is in the root, the finding is parsed', () => {
		walk(
			{
				files: { 'a.sh': 'echo $x\n', 'notes.md': '# n\n' },
				tools: [shellcheckTool],
				probes: PROBES,
				rows: { [runKey(['a.sh'])]: shellcheckJson(3) },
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
				// place root: cwd is not set, the port launches in the repository root.
				expect(calls.at(-1)?.cwd).toBeUndefined();
			},
		);
	});

	test('code 2: the part is unavailable with the first stderr line', () => {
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

	test('a script without extension with a shebang counts, without a shebang it does not', () => {
		walk(
			{
				files: { 'bin/run': '#!/usr/bin/env bash\necho\n', 'bin/data': 'plain\n' },
				tools: [shellcheckTool],
				probes: PROBES,
				rows: { [runKey(['bin/run'])]: shellcheckJson() },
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

	test('a tracked script that is not on disk is not handed to shellcheck', () => {
		walk(
			{
				files: { 'a.sh': 'echo\n' },
				tools: [shellcheckTool],
				probes: PROBES,
				rows: { [GIT]: tracked('a.sh', 'gone.sh'), [runKey(['a.sh'])]: shellcheckJson() },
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

	test('SHELLCHECK_OPTS of the run does not reach the launches', () => {
		walk(
			{
				files: { 'a.sh': 'echo\n' },
				tools: [shellcheckTool],
				probes: PROBES,
				env: { SHELLCHECK_OPTS: '-x', KEEP: 'kept' },
				rows: { [runKey(['a.sh'])]: shellcheckJson() },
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

describe('real shellcheck', () => {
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

	// The walk of [shellcheck] on committed files; the root is empty after the walk.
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
	// The part is read by the real shellcheck of the root pin over the whole set; findings are rule, path, line.
	function hits(part: ReturnType<typeof check>['part'], files: number) {
		if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
		const pin = ROOT_PINS.shellcheck;
		if (pin === undefined) throw new Error('the root .prototools has no shellcheck pin');
		expect([part.version, part.files]).toStrictEqual([pin, files]);
		return part.violations.map(({ rule, path, line }) => ({ rule, path, line }));
	}
	const shellcheckRun = (runs: ReturnType<typeof check>['runs']) =>
		runs.find((r) => r.argv[0] === '-f');

	test(
		'error and warning; info and style stay silent',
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
		'.shellcheckrc and a directive take effect',
		() => {
			const x = BASH_SCRIPT.replace('for f', '# shellcheck disable=SC2045\nfor f');
			const { part, runs } = check({ 'x.sh': x, '.shellcheckrc': 'disable=SC2128\n' });
			expect(hits(part, 1)).toStrictEqual([]);
			// Code 1: info and style (SC2086, SC2006) remain, below the parse threshold; no findings.
			expect(shellcheckRun(runs)?.code).toBe(1);
		},
		TIMEOUT,
	);

	test(
		'a file without extension and a name with a space',
		() => {
			const { part } = check({
				'bin/run': '#!/bin/sh -e\na=(x); echo "$a"\n',
				'with space': '#!/bin/bash\narr=(a b); echo $arr\n',
			});
			const rows = hits(part, 2);
			// bin/run is the sh dialect from the shebang: SC3030 (arrays in sh); SC2128 on the same lines is a finding too.
			expect(rows.filter((r) => r.path === 'bin/run').map((r) => r.rule)).toContain('SC3030');
			expect(rows.filter((r) => r.path === 'with space')).toStrictEqual([
				{ rule: 'SC2128', path: 'with space', line: 2 },
			]);
		},
		TIMEOUT,
	);

	test(
		'a file named like a flag in the root is checked',
		() => {
			const { part } = check({ '-x': '#!/bin/bash\ncd dir\n' });
			expect(hits(part, 1)).toStrictEqual([{ rule: 'SC2164', path: '-x', line: 2 }]);
		},
		TIMEOUT,
	);

	test(
		'source without -x is info, not a finding',
		() => {
			// A source without extension and shebang is not in the set: shellcheck gets only a.sh and sees SC1091 (info).
			const { part, runs } = check({
				'a.sh': '#!/bin/bash\nsource ./lib/other\n',
				'lib/other': 'true\n',
			});
			expect(hits(part, 1)).toStrictEqual([]);
			expect(shellcheckRun(runs)?.code).toBe(1);
		},
		TIMEOUT,
	);

	test(
		'SHELLCHECK_OPTS of the run does not silence findings: the entry adjustment strips the variable',
		() => {
			// -S error would hide warning SC2128 if the variable reached the launch.
			const { part } = check({ 'x.sh': BASH_SCRIPT }, { SHELLCHECK_OPTS: '-S error' });
			expect(hits(part, 1).map((r) => r.rule)).toStrictEqual(['SC2045', 'SC2128']);
		},
		TIMEOUT,
	);
});
