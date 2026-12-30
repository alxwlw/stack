import { describe, expect, test } from 'bun:test';

import { actionlintArgv, actionlintTool, parseActionlint } from './guardrails-actionlint.ts';
import { type GuardrailRun } from './guardrails-tool.ts';

const run = (code: number, out: string, err = ''): GuardrailRun => ({ code, out, err });
const item = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	message: 'bad expression',
	filepath: '.github/workflows/a.yml',
	line: 7,
	column: 3,
	kind: 'expression',
	snippet: '',
	end_column: 9,
	...over,
});
const out = (items: unknown[]): string => JSON.stringify(items);
const SHAPE = { unavailable: 'output has an unexpected shape: errors' };
const sc = (text: string) => `shellcheck reported issue in this script: ${text}`;

test('actionlintArgv: flags come before files, shellcheck is pinned', () => {
	expect(actionlintArgv('/x/sc', ['.github/workflows/b c.yml'])).toEqual([
		'-format',
		'{{json .}}',
		'-shellcheck=/x/sc',
		'-pyflakes=',
		'.github/workflows/b c.yml',
	]);
});

test('actionlintArgv: without shellcheck it is explicitly off', () => {
	expect(actionlintArgv(undefined, ['a.yml'])).toContain('-shellcheck=');
	expect(actionlintArgv(undefined, ['a.yml'])).not.toContain('-shellcheck=undefined');
});

test('parseActionlint: code 0 with empty stdout is empty', () => {
	expect(parseActionlint(run(0, ''))).toEqual([]);
});

test('parseActionlint: code 0 with an empty array is empty', () => {
	expect(parseActionlint(run(0, '[]\n'))).toEqual([]);
});

test('parseActionlint: code 1 with an empty array is unavailable', () => {
	expect(parseActionlint(run(1, '[]'))).toEqual({
		unavailable: 'exited with 1 and reported nothing',
	});
});

test('parseActionlint: code 1 with empty stdout is not JSON', () => {
	expect(parseActionlint(run(1, ''))).toEqual({ unavailable: 'output is not JSON' });
});

test('parseActionlint: not JSON', () => {
	expect(parseActionlint(run(1, 'oops'))).toEqual({ unavailable: 'output is not JSON' });
});

test('parseActionlint: code 3 gives the first stderr line', () => {
	const err = 'could not read "x.yml": open x.yml: no such file or directory';
	expect(parseActionlint(run(3, '', `${err}\n`))).toEqual({ unavailable: err });
});

test('parseActionlint: code 2 without stderr', () => {
	expect(parseActionlint(run(2, ''))).toEqual({ unavailable: 'exited with 2' });
});

test('parseActionlint: other kinds give rule = kind, the message as is', () => {
	expect(parseActionlint(run(1, out([item()])))).toEqual([
		{
			tool: 'actionlint',
			rule: 'expression',
			path: '.github/workflows/a.yml',
			line: 7,
			message: 'bad expression',
		},
	]);
});

test('parseActionlint: shellcheck at info level is not a finding', () => {
	const m = sc('SC2086:info:1:6: Double quote to prevent globbing and word splitting');
	expect(parseActionlint(run(1, out([item({ kind: 'shellcheck', message: m })])))).toEqual([]);
});

test('parseActionlint: shellcheck at style level is not a finding', () => {
	const m = sc('SC2006:style:1:6: Use $(...) notation instead of legacy backticks.');
	expect(parseActionlint(run(1, out([item({ kind: 'shellcheck', message: m })])))).toEqual([]);
});

test('parseActionlint: shellcheck at warning level gives the SC code and the text without prefix', () => {
	const m = sc("SC2164:warning:1:1: Use 'cd … || exit' in case cd fails.\nmore");
	expect(parseActionlint(run(1, out([item({ kind: 'shellcheck', message: m })])))).toEqual([
		{
			tool: 'actionlint',
			rule: 'SC2164',
			path: '.github/workflows/a.yml',
			line: 7,
			message: "Use 'cd … || exit' in case cd fails.\nmore",
		},
	]);
});

test('parseActionlint: shellcheck at error level is a finding', () => {
	const m = sc('SC2045:error:1:10: Iterating over ls output is fragile.');
	const v = parseActionlint(run(1, out([item({ kind: 'shellcheck', message: m })])));
	expect(Array.isArray(v) ? v.map((x) => x.rule) : v).toEqual(['SC2045']);
});

test('parseActionlint: shellcheck without prefix gives rule shellcheck and the whole message', () => {
	expect(
		parseActionlint(run(1, out([item({ kind: 'shellcheck', message: 'something odd' })]))),
	).toEqual([
		{
			tool: 'actionlint',
			rule: 'shellcheck',
			path: '.github/workflows/a.yml',
			line: 7,
			message: 'something odd',
		},
	]);
});

test('parseActionlint: shape — each required field and non-objects', () => {
	for (const bad of [{ message: 5 }, { filepath: null }, { line: '7' }, { kind: 3 }]) {
		expect(parseActionlint(run(1, out([item(bad)])))).toEqual(SHAPE);
	}
	for (const missing of ['message', 'filepath', 'line', 'kind']) {
		const { [missing]: _drop, ...rest } = item();
		expect(parseActionlint(run(1, out([rest])))).toEqual(SHAPE);
	}
});

test('parseActionlint: shape — null and a number in the array', () => {
	expect(parseActionlint(run(1, '[null]'))).toEqual(SHAPE);
	expect(parseActionlint(run(1, '[7]'))).toEqual(SHAPE);
});

test('parseActionlint: shape — not an array', () => {
	expect(parseActionlint(run(1, '{}'))).toEqual(SHAPE);
	expect(parseActionlint(run(1, 'null'))).toEqual(SHAPE);
	expect(parseActionlint(run(0, '{"a":1}'))).toEqual(SHAPE);
});

test('parseActionlint: keeps the order of the tool', () => {
	const v = parseActionlint(
		run(1, out([item({ line: 9, kind: 'syntax-check' }), item({ line: 2, kind: 'expression' })])),
	);
	expect(Array.isArray(v) ? v.map((x) => `${x.line}:${x.rule}`) : v).toEqual([
		'9:syntax-check',
		'2:expression',
	]);
});

describe('actionlintTool', () => {
	test('the shape of the entry', () => {
		expect(actionlintTool.name).toBe('actionlint');
		expect(actionlintTool.place).toBe('root');
		expect(actionlintTool.companion).toBe('shellcheck');
		expect(actionlintTool.binary.proto).toBe('actionlint');
		expect(actionlintTool.binary.versionArgv).toStrictEqual(['-version']);
		for (const absent of ['environment', 'emptyHome', 'precondition', 'follow']) {
			expect(absent in actionlintTool).toBe(false);
		}
	});

	test('files: only top-level workflows', () => {
		expect(
			actionlintTool.files({
				root: '/r',
				files: ['.github/workflows/ci.yml', 'a.yml', '.github/workflows/sub/x.yml'],
			}),
		).toStrictEqual(['.github/workflows/ci.yml']);
	});

	test('argv: the companion is the path to shellcheck, without it the flag is empty', () => {
		const set = ['.github/workflows/ci.yml'];
		expect(actionlintTool.argv({ set, files: [], companion: '/x/sc' })).toStrictEqual([
			'-format',
			'{{json .}}',
			'-shellcheck=/x/sc',
			'-pyflakes=',
			'.github/workflows/ci.yml',
		]);
		expect(actionlintTool.argv({ set, files: [], companion: undefined })[2]).toBe('-shellcheck=');
	});

	test('version: a bare first line', () => {
		const { version } = actionlintTool.binary;
		expect(
			version(
				'1.7.12\ninstalled by downloading from release page\nbuilt with go1.26.1 compiler for linux/amd64\n',
			),
		).toBe('1.7.12');
		expect(version('garbage\n')).toBeUndefined();
	});
});
