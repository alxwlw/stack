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

describe('аргументы', () => {
	test('json, --no-fail и -- перед путями, порядок путей сохранён', () => {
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
	test('пустой массив — нет находок', () => {
		expect(parseHadolint(run('[]'))).toStrictEqual([]);
	});

	test('error и warning — находки, info и style отброшены', () => {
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

	test('непустой stderr при коде 0 — недоступность с первой непустой строкой', () => {
		const line =
			"Error parsing your config file in  '/c/.hadolint.yaml': YAML parse exception at x";
		expect(parseHadolint(run('[]', { err: `\n${line}\nвторая строка\n` }))).toStrictEqual({
			unavailable: line,
		});
	});

	describe('сломанный конфиг — первая строка до литерального \\n', () => {
		const head = "Error parsing your config file in  '/c/.hadolint.yaml':";
		const tail = 'AesonException "Error in $.ignored: expected Text"';
		const literal = `${head}\\n${tail}\\n`;
		const real = `${head}\n${tail}\n`;
		test.each([
			['код 1, литерал', run('', { code: 1, err: literal })],
			['код 1, перевод строки', run('', { code: 1, err: real })],
			['код 0, литерал', run('[]', { err: literal })],
			['код 0, перевод строки', run('[]', { err: real })],
		])('%s', (_name, r) => {
			expect(parseHadolint(r)).toStrictEqual({ unavailable: head });
		});
	});

	test('shortReason: до литерала или перевода строки, без пробелов по краям', () => {
		expect(shortReason('  a b \\n c')).toBe('a b');
		expect(shortReason('a\nb')).toBe('a');
		expect(shortReason('a\\nb\nc')).toBe('a');
		expect(shortReason('plain')).toBe('plain');
	});

	test('код 1 и пустой stdout — недоступность со строкой stderr', () => {
		const err =
			'hadolint: missing.Dockerfile: withBinaryFile: does not exist (No such file or directory)';
		expect(parseHadolint(run('', { code: 1, err: `${err}\n` }))).toStrictEqual({
			unavailable: err,
		});
		expect(parseHadolint(run('', { code: 1 }))).toStrictEqual({ unavailable: 'exited with 1' });
	});

	test('не JSON, в том числе JSON с приклеенным tty-выводом', () => {
		expect(parseHadolint(run('x'))).toStrictEqual({ unavailable: 'output is not JSON' });
		expect(parseHadolint(run('[]\nDockerfile:5 DL3025 warning: m\n'))).toStrictEqual({
			unavailable: 'output is not JSON',
		});
	});

	test.each([
		['не массив', '{}'],
		['элемент не объект', '[1]'],
		['элемент null', '[null]'],
		['без line', JSON.stringify([item({ line: undefined })])],
		['line строкой', JSON.stringify([item({ line: '4' })])],
		['без code', JSON.stringify([item({ code: undefined })])],
		['без file', JSON.stringify([item({ file: undefined })])],
		['без message', JSON.stringify([item({ message: undefined })])],
		['level fatal', JSON.stringify([item({ level: 'fatal' })])],
		[
			'info-находка после битого элемента',
			JSON.stringify([item({ level: 'info' }), item({ line: null })]),
		],
	])('форма: %s', (_name, out) => {
		expect(parseHadolint(run(out))).toStrictEqual({
			unavailable: 'output has an unexpected shape: findings',
		});
	});
});

describe('hadolintEnvironment', () => {
	test('срезает HADOLINT_* и только их', () => {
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
	test('форма записи', () => {
		expect(hadolintTool.name).toBe('hadolint');
		expect(hadolintTool.place).toBe('copy');
		expect(hadolintTool.emptyHome).toBe(true);
		expect(hadolintTool.binary.proto).toBe('hadolint');
		expect(hadolintTool.binary.versionArgv).toStrictEqual(['--version']);
		expect(hadolintTool.environment).toBe(hadolintEnvironment);
	});

	test('версия: первая строка Haskell Dockerfile Linter <версия>; голая версия не принимается', () => {
		const { version } = hadolintTool.binary;
		expect(version('Haskell Dockerfile Linter 2.15.1\n')).toBe('2.15.1');
		expect(version('2.15.1\n')).toBeUndefined();
		expect(version('noise\nHaskell Dockerfile Linter 2.15.1\n')).toBeUndefined();
	});

	test('files — Dockerfile любого вида, argv — hadolintArgv набора', () => {
		expect(
			hadolintTool.files({ root: '/r', files: ['Dockerfile', 'a.txt', 'x/app.Dockerfile'] }),
		).toStrictEqual(['Dockerfile', 'x/app.Dockerfile']);
		expect(
			hadolintTool.argv({ set: ['Dockerfile'], files: [], companion: undefined }),
		).toStrictEqual(hadolintArgv(['Dockerfile']));
	});
});
