import { describe, expect, test } from 'bun:test';

import {
	hadolintArgv,
	hadolintEnvironment,
	hadolintTool,
	parseHadolint,
	shortReason,
} from './guardrails-hadolint.ts';
import { type GuardrailRun } from './guardrails-tool.ts';

const run = (out: string, over: Partial<GuardrailRun> = {}): GuardrailRun => ({
	code: 0,
	out,
	err: '',
	...over,
});
const item = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	code: 'DL3025',
	column: 1,
	file: 'Dockerfile',
	level: 'warning',
	line: 4,
	message: 'Use arguments JSON notation for CMD and ENTRYPOINT arguments',
	...over,
});

describe('arguments', () => {
	test('json, --no-fail and -- before the paths, path order kept', () => {
		expect(hadolintArgv(['Dockerfile', '-x.Dockerfile'])).toStrictEqual([
			'-f',
			'json',
			'--no-fail',
			'--',
			'Dockerfile',
			'-x.Dockerfile',
		]);
	});
});

describe('parseHadolint', () => {
	test('an empty array means no findings', () => {
		expect(parseHadolint(run('[]'))).toStrictEqual([]);
	});

	test('error and warning are findings, info and style are dropped', () => {
		const out = JSON.stringify([
			item({ code: 'DL1000', level: 'error', file: 'a/Dockerfile', line: 2, message: 'm-error' }),
			item({ code: 'DL3025', level: 'warning', file: 'b/Dockerfile', line: 5, message: 'm-warn' }),
			item({ code: 'DL3066', level: 'info', line: 3, message: 'm-info' }),
			item({ code: 'DL3059', level: 'style', line: 7, message: 'm-style' }),
		]);
		expect(parseHadolint(run(out))).toStrictEqual([
			{ tool: 'hadolint', rule: 'DL1000', path: 'a/Dockerfile', line: 2, message: 'm-error' },
			{ tool: 'hadolint', rule: 'DL3025', path: 'b/Dockerfile', line: 5, message: 'm-warn' },
		]);
	});

	test('a non-empty stderr on code 0 is unavailable with the first non-empty line', () => {
		const line =
			"Error parsing your config file in  '/c/.hadolint.yaml': YAML parse exception at x";
		expect(parseHadolint(run('[]', { err: `\n${line}\nsecond line\n` }))).toStrictEqual({
			unavailable: line,
		});
	});

	describe('broken config: the first line up to a literal \\n', () => {
		const head = "Error parsing your config file in  '/c/.hadolint.yaml':";
		const tail = 'AesonException "Error in $.ignored: expected Text"';
		const literal = `${head}\\n${tail}\\n`;
		const real = `${head}\n${tail}\n`;
		test.each([
			['code 1, literal', run('', { code: 1, err: literal })],
			['code 1, newline', run('', { code: 1, err: real })],
			['code 0, literal', run('[]', { err: literal })],
			['code 0, newline', run('[]', { err: real })],
		])('%s', (_name, r) => {
			expect(parseHadolint(r)).toStrictEqual({ unavailable: head });
		});
	});

	test('shortReason: up to a literal or a newline, trimmed', () => {
		expect(shortReason('  a b \\n c')).toBe('a b');
		expect(shortReason('a\nb')).toBe('a');
		expect(shortReason('a\\nb\nc')).toBe('a');
		expect(shortReason('plain')).toBe('plain');
	});

	test('code 1 with empty stdout is unavailable with the stderr line', () => {
		const err =
			'hadolint: missing.Dockerfile: withBinaryFile: does not exist (No such file or directory)';
		expect(parseHadolint(run('', { code: 1, err: `${err}\n` }))).toStrictEqual({
			unavailable: err,
		});
		expect(parseHadolint(run('', { code: 1 }))).toStrictEqual({ unavailable: 'exited with 1' });
	});

	test('not JSON, including JSON with tty output glued to it', () => {
		expect(parseHadolint(run('x'))).toStrictEqual({ unavailable: 'output is not JSON' });
		expect(parseHadolint(run('[]\nDockerfile:5 DL3025 warning: m\n'))).toStrictEqual({
			unavailable: 'output is not JSON',
		});
	});

	test.each([
		['not an array', '{}'],
		['an item is not an object', '[1]'],
		['a null item', '[null]'],
		['no line', JSON.stringify([item({ line: undefined })])],
		['line as a string', JSON.stringify([item({ line: '4' })])],
		['no code', JSON.stringify([item({ code: undefined })])],
		['no file', JSON.stringify([item({ file: undefined })])],
		['no message', JSON.stringify([item({ message: undefined })])],
		['level fatal', JSON.stringify([item({ level: 'fatal' })])],
		[
			'an info finding after a broken item',
			JSON.stringify([item({ level: 'info' }), item({ line: null })]),
		],
	])('shape: %s', (_name, out) => {
		expect(parseHadolint(run(out))).toStrictEqual({
			unavailable: 'output has an unexpected shape: findings',
		});
	});
});

describe('hadolintEnvironment', () => {
	test('strips HADOLINT_* and only them', () => {
		const input = Object.freeze({
			HADOLINT_IGNORE: 'DL3000',
			HADOLINT_FORMAT: 'json',
			HADOLINT_BIN: '/x/hadolint',
			HADOLINTX: 'keep',
			PATH: '/bin',
		});
		expect(hadolintEnvironment(input)).toStrictEqual({ HADOLINTX: 'keep', PATH: '/bin' });
	});
});

describe('hadolintTool', () => {
	test('the shape of the entry', () => {
		expect(hadolintTool.name).toBe('hadolint');
		expect(hadolintTool.place).toBe('copy');
		expect(hadolintTool.emptyHome).toBe(true);
		expect(hadolintTool.binary.proto).toBe('hadolint');
		expect(hadolintTool.binary.versionArgv).toStrictEqual(['--version']);
		expect(hadolintTool.environment).toBe(hadolintEnvironment);
	});

	test('version: the first line is Haskell Dockerfile Linter <version>; a bare version is not accepted', () => {
		const { version } = hadolintTool.binary;
		expect(version('Haskell Dockerfile Linter 2.15.1\n')).toBe('2.15.1');
		expect(version('2.15.1\n')).toBeUndefined();
		expect(version('noise\nHaskell Dockerfile Linter 2.15.1\n')).toBeUndefined();
	});

	test('files: a Dockerfile of any kind, argv: hadolintArgv of the set', () => {
		expect(
			hadolintTool.files({ root: '/r', files: ['Dockerfile', 'a.txt', 'x/app.Dockerfile'] }),
		).toStrictEqual(['Dockerfile', 'x/app.Dockerfile']);
		expect(
			hadolintTool.argv({ set: ['Dockerfile'], files: [], companion: undefined }),
		).toStrictEqual(hadolintArgv(['Dockerfile']));
	});
});
