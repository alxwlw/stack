import { describe, expect, test } from 'bun:test';

import { yamlFiles } from './guardrails-files.ts';
import { type GuardrailRun } from './guardrails-tool.ts';
import {
	parseYamllint,
	PATHSPEC_VERSION,
	PYYAML_VERSION,
	YAMLLINT_VERSION,
	yamllintArgv,
	yamllintConfig,
	yamllintEnvironment,
	yamllintTool,
} from './guardrails-yamllint.ts';

const run = (out: string, over: Partial<GuardrailRun> = {}): GuardrailRun => ({
	code: 0,
	out,
	err: '',
	...over,
});

describe('arguments, config and files', () => {
	test('argv is built from YAMLLINT_VERSION, PYYAML_VERSION and PATHSPEC_VERSION', () => {
		expect(yamllintArgv('.yamllint')).toStrictEqual([
			'tool',
			'run',
			'-q',
			'--from',
			`yamllint==${YAMLLINT_VERSION}`,
			'--with',
			`pyyaml==${PYYAML_VERSION}`,
			'--with',
			`pathspec==${PATHSPEC_VERSION}`,
			'yamllint',
			'-f',
			'parsable',
			'-c',
			'.yamllint',
			'.',
		]);
		expect(yamllintArgv('.yamllint.yml').at(-2)).toBe('.yamllint.yml');
	});

	test('versions are exact x.y.z', () => {
		expect(YAMLLINT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
		// PyPI packages are released both as x.y (6.1) and as x.y.z: the form of an exact version, not of a range.
		const EXACT_PYPI = /^\d+(\.\d+)+$/;
		expect(PYYAML_VERSION).toMatch(EXACT_PYPI);
		expect(PATHSPEC_VERSION).toMatch(EXACT_PYPI);
		for (const ok of ['6.1', '6.0.5']) expect(ok).toMatch(EXACT_PYPI);
		for (const bad of ['>=6', '^6.0.4', '6.*']) expect(bad).not.toMatch(EXACT_PYPI);
	});

	test('the config is the first from the list that is among the files', () => {
		expect(yamllintConfig(['.yamllint.yaml', '.yamllint'])).toBe('.yamllint');
		expect(yamllintConfig(['.yamllint.yml'])).toBe('.yamllint.yml');
		expect(yamllintConfig(['.yamllint.yml', '.yamllint.yaml'])).toBe('.yamllint.yaml');
		expect(yamllintConfig([])).toBeUndefined();
		expect(yamllintConfig(['sub/.yamllint'])).toBeUndefined();
		expect(yamllintConfig(['apps/api/.yamllint', 'a.yml'])).toBeUndefined();
	});

	test('yamlFiles: .yaml and .yml by basename, case matters, input order', () => {
		expect(yamlFiles(['a.yml', 'b/c.yaml', 'd.YML', 'e.yml.txt', '.f.yml'])).toStrictEqual([
			'a.yml',
			'b/c.yaml',
			'.f.yml',
		]);
	});
});

describe('parseYamllint', () => {
	test('code 0 with empty stdout means no findings', () => {
		expect(parseYamllint(run(''))).toStrictEqual([]);
	});

	test('a warning on code 0 is a finding', () => {
		expect(
			parseYamllint(
				run('./truthy.yaml:1:4: [warning] truthy value should be one of [false, true] (truthy)\n'),
			),
		).toStrictEqual([
			{
				tool: 'yamllint',
				rule: 'truthy',
				path: 'truthy.yaml',
				line: 1,
				message: 'truthy value should be one of [false, true]',
			},
		]);
	});

	test('an error on code 1 is a finding, the path without a leading ./', () => {
		expect(
			parseYamllint(
				run('./dup.yml:2:1: [error] duplication of key "a" in mapping (key-duplicates)\n', {
					code: 1,
				}),
			),
		).toStrictEqual([
			{
				tool: 'yamllint',
				rule: 'key-duplicates',
				path: 'dup.yml',
				line: 2,
				message: 'duplication of key "a" in mapping',
			},
		]);
	});

	test('a path with a colon and a message with parentheses', () => {
		expect(
			parseYamllint(
				run(
					"./a:b.yml:3:1: [error] syntax error: expected the node content, but found '<stream end>' (syntax)\n",
					{ code: 1 },
				),
			),
		).toMatchObject([{ path: 'a:b.yml', rule: 'syntax', line: 3 }]);
		expect(parseYamllint(run('./x.yml:1:1: [warning] found (x) here (truthy)\n'))).toMatchObject([
			{ rule: 'truthy', message: 'found (x) here', path: 'x.yml' },
		]);
	});

	test('the order of findings is the order of lines', () => {
		const out = './b.yml:5:1: [warning] w (truthy)\n./a.yml:2:1: [error] e (syntax)\n';
		const parsed = parseYamllint(run(out, { code: 1 }));
		if (!Array.isArray(parsed)) throw new Error(JSON.stringify(parsed));
		expect(parsed.map((v) => `${v.path}:${v.line}`)).toStrictEqual(['b.yml:5', 'a.yml:2']);
	});

	test('a Python traceback is unavailability with the last stderr line', () => {
		const last = "FileNotFoundError: [Errno 2] No such file or directory: '.yamllint-ignores'";
		const err = `Traceback (most recent call last):\n  File "x.py", line 1, in <module>\n${last}\n`;
		expect(parseYamllint(run('', { code: 1, err }))).toStrictEqual({ unavailable: last });
	});

	test('a uv error is unavailability with the error: line', () => {
		const err = [
			'error: No solution found when resolving tool dependencies:',
			'  ╰─▶ Because yamllint was not found in the cache and you require yamllint==1.38.0',
			'  hint: Packages were unavailable because the network was disabled.',
			'',
		].join('\n');
		expect(parseYamllint(run('', { code: 1, err }))).toStrictEqual({
			unavailable: 'error: No solution found when resolving tool dependencies:',
		});
	});

	test('code 255 is unavailability with the stderr line', () => {
		const err = "[Errno 2] No such file or directory: 'missing.yml'\n";
		expect(parseYamllint(run('', { code: 255, err }))).toStrictEqual({
			unavailable: "[Errno 2] No such file or directory: 'missing.yml'",
		});
	});

	test('a code other than 0 and 1 without stderr gives exited with <code>', () => {
		expect(parseYamllint(run('', { code: 2 }))).toStrictEqual({ unavailable: 'exited with 2' });
	});

	test('a non-empty stderr on code 0 is unavailability', () => {
		expect(parseYamllint(run('', { err: 'warn: x\n' }))).toStrictEqual({ unavailable: 'warn: x' });
	});

	test('garbage in stdout is an unexpected shape', () => {
		expect(parseYamllint(run('garbage'))).toStrictEqual({
			unavailable: 'output has an unexpected shape: lines',
		});
	});

	test('code 1 with only a warning and code 0 with an error are inconsistent', () => {
		expect(parseYamllint(run('./a.yml:1:1: [warning] w (truthy)\n', { code: 1 }))).toStrictEqual({
			unavailable: 'exited with 1 and reported no error',
		});
		expect(parseYamllint(run('', { code: 1 }))).toStrictEqual({
			unavailable: 'exited with 1 and reported no error',
		});
		expect(parseYamllint(run('./a.yml:1:1: [error] e (syntax)\n'))).toStrictEqual({
			unavailable: 'exited with 0 and reported an error',
		});
	});
});

describe('yamllintEnvironment', () => {
	test('strips YAMLLINT_CONFIG_FILE and only it', () => {
		const input = Object.freeze({ YAMLLINT_CONFIG_FILE: 'c', UV_OFFLINE: '1', PATH: '/bin' });
		expect(yamllintEnvironment(input)).toStrictEqual({ UV_OFFLINE: '1', PATH: '/bin' });
	});
});

describe('yamllintTool', () => {
	test('the shape of the entry: the binary is uv, the note version is a constant', () => {
		expect(yamllintTool.name).toBe('yamllint');
		expect(yamllintTool.place).toBe('copy');
		expect(yamllintTool.binary.proto).toBe('uv');
		expect(yamllintTool.binary.versionArgv).toStrictEqual(['--version']);
		expect(yamllintTool.binary.reportedVersion).toBe(YAMLLINT_VERSION);
		expect(yamllintTool.environment).toBe(yamllintEnvironment);
	});

	test('uv version: the first line is uv <version> (…)', () => {
		const { version } = yamllintTool.binary;
		expect(version('uv 0.13.9 (x86_64-unknown-linux-gnu)\n')).toBe('0.13.9');
		expect(version('uv 0.13.9\n')).toBe('0.13.9');
		expect(version('0.13.9\n')).toBeUndefined();
		expect(version('noise\nuv 0.13.9\n')).toBeUndefined();
	});

	test('precondition: no config among the files is unavailability', () => {
		expect(yamllintTool.precondition(['a.yml'])).toStrictEqual({
			unavailable: 'no yamllint config among tracked files (.yamllint)',
		});
		expect(yamllintTool.precondition(['a.yml', '.yamllint.yml'])).toBeUndefined();
	});

	test('argv: the config by the order of YAMLLINT_CONFIG_FILES; without a config it throws', () => {
		expect(
			yamllintTool.argv({
				set: ['a.yml'],
				files: ['.yamllint.yml', '.yamllint.yaml'],
				companion: undefined,
			}),
		).toStrictEqual(yamllintArgv('.yamllint.yaml'));
		expect(() =>
			yamllintTool.argv({ set: ['a.yml'], files: ['a.yml'], companion: undefined }),
		).toThrow(Error);
	});

	test('files are YAML by basename', () => {
		expect(yamllintTool.files({ root: '/r', files: ['a.yml', 'b.txt', 'c/d.yaml'] })).toStrictEqual(
			['a.yml', 'c/d.yaml'],
		);
	});
});
