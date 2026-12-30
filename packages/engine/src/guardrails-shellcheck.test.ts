import { rmSync } from 'node:fs';

import { describe, expect, test } from 'bun:test';

import {
	parseShellcheck,
	QUIET_LEVELS,
	shellcheckArgv,
	shellcheckEnvironment,
	shellcheckTool,
} from './guardrails-shellcheck.ts';
import { type GuardrailRun } from './guardrails-tool.ts';
import { repoDir } from './testkit.ts';

const comment = (file: string, line: number, level: string, code: number) => ({
	file,
	line,
	endLine: line,
	column: 1,
	endColumn: 2,
	level,
	code,
	message: `message ${code}`,
	fix: null,
});
const json = (comments: unknown[]): string => JSON.stringify({ comments });
const run = (code: number, out: string, err = ''): GuardrailRun => ({ code, out, err });

test('shellcheckArgv: json1 and the files as is', () => {
	expect(shellcheckArgv(['a.sh', 'with space'])).toEqual([
		'-f',
		'json1',
		'--',
		'a.sh',
		'with space',
	]);
});

test('QUIET_LEVELS: info and style', () => {
	expect([...QUIET_LEVELS].sort()).toEqual(['info', 'style']);
});

test('parseShellcheck: error and warning are findings, info and style are not', () => {
	const out = json([
		comment('a.sh', 2, 'error', 2045),
		comment('a.sh', 3, 'warning', 2128),
		comment('a.sh', 4, 'info', 2086),
		comment('a.sh', 5, 'style', 2006),
	]);
	expect(parseShellcheck(run(1, out))).toEqual([
		{ tool: 'shellcheck', rule: 'SC2045', path: 'a.sh', line: 2, message: 'message 2045' },
		{ tool: 'shellcheck', rule: 'SC2128', path: 'a.sh', line: 3, message: 'message 2128' },
	]);
});

test('parseShellcheck: code 1 with only info is empty', () => {
	expect(parseShellcheck(run(1, json([comment('a.sh', 1, 'info', 2086)])))).toEqual([]);
});

test('parseShellcheck: code 0, an empty array and stderr is empty', () => {
	expect(parseShellcheck(run(0, json([]), 'noise'))).toEqual([]);
});

test('parseShellcheck: code 1 without comments is unavailable', () => {
	expect(parseShellcheck(run(1, json([])))).toEqual({
		unavailable: 'exited with 1 and reported nothing',
	});
});

test('parseShellcheck: code 2 gives the first stderr line', () => {
	const err = 'gone.sh: gone.sh: openBinaryFile: does not exist (No such file or directory)';
	expect(parseShellcheck(run(2, json([]), `${err}\n`))).toEqual({ unavailable: err });
});

test('parseShellcheck: not JSON', () => {
	expect(parseShellcheck(run(1, 'oops'))).toEqual({ unavailable: 'output is not JSON' });
});

test('parseShellcheck: the output shape', () => {
	const shape = { unavailable: 'output has an unexpected shape: comments' };
	expect(parseShellcheck(run(1, '{"comments":[{"file":"a.sh"}]}'))).toEqual(shape);
	expect(
		parseShellcheck(run(1, json([{ ...comment('a.sh', 1, 'error', 2045), code: '2045' }]))),
	).toEqual(shape);
	const base = comment('a.sh', 1, 'error', 2045);
	for (const bad of [{ file: 1 }, { line: '2' }, { level: 5 }, { message: null }]) {
		expect(parseShellcheck(run(1, json([{ ...base, ...bad }])))).toEqual(shape);
	}
	expect(parseShellcheck(run(1, '{"comments":[null]}'))).toEqual(shape);
	expect(parseShellcheck(run(1, '{}'))).toEqual(shape);
	expect(parseShellcheck(run(1, 'null'))).toEqual(shape);
	expect(parseShellcheck(run(1, '{"comments":[7]}'))).toEqual(shape);
});

test('parseShellcheck: an unknown level is a finding', () => {
	expect(parseShellcheck(run(1, json([comment('a.sh', 7, 'note', 1000)])))).toEqual([
		{ tool: 'shellcheck', rule: 'SC1000', path: 'a.sh', line: 7, message: 'message 1000' },
	]);
});

test('shellcheckEnvironment strips SHELLCHECK_OPTS and only it', () => {
	const input = Object.freeze({ SHELLCHECK_OPTS: '-x', SHELLCHECK_BIN: '/x/sc', PATH: '/bin' });
	expect(shellcheckEnvironment(input)).toStrictEqual({ SHELLCHECK_BIN: '/x/sc', PATH: '/bin' });
});

describe('shellcheckTool', () => {
	test('the shape of the entry', () => {
		expect(shellcheckTool.name).toBe('shellcheck');
		expect(shellcheckTool.place).toBe('root');
		expect(shellcheckTool.binary.proto).toBe('shellcheck');
		expect(shellcheckTool.binary.versionArgv).toStrictEqual(['--version']);
		expect(shellcheckTool.environment).toBe(shellcheckEnvironment);
	});

	test('version: the `version:` line', () => {
		const { version } = shellcheckTool.binary;
		expect(
			version('ShellCheck - shell script analysis tool\nversion: 0.11.0\nlicense: GPL\n'),
		).toBe('0.11.0');
		expect(version('garbage')).toBeUndefined();
	});

	test('files: the .sh extension and a shell shebang', () => {
		const root = repoDir({ 'a.sh': 'echo\n', b: '#!/bin/bash\n', 'c.txt': 'x\n' });
		try {
			expect(shellcheckTool.files({ root, files: ['a.sh', 'b', 'c.txt'] })).toStrictEqual([
				'a.sh',
				'b',
			]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test('argv: json1 and `--` before the paths', () => {
		expect(shellcheckTool.argv({ set: ['a.sh'], files: [], companion: undefined })).toStrictEqual([
			'-f',
			'json1',
			'--',
			'a.sh',
		]);
	});
});
