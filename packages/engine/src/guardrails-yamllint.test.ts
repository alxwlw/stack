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

describe('аргументы, конфиг и файлы', () => {
	test('argv собран из YAMLLINT_VERSION, PYYAML_VERSION и PATHSPEC_VERSION', () => {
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

	test('версии — точные x.y.z', () => {
		expect(YAMLLINT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
		// PyPI-пакеты выходят и как x.y (6.1), и как x.y.z: форма точной версии, не диапазона.
		const EXACT_PYPI = /^\d+(\.\d+)+$/;
		expect(PYYAML_VERSION).toMatch(EXACT_PYPI);
		expect(PATHSPEC_VERSION).toMatch(EXACT_PYPI);
		for (const ok of ['6.1', '6.0.5']) expect(ok).toMatch(EXACT_PYPI);
		for (const bad of ['>=6', '^6.0.4', '6.*']) expect(bad).not.toMatch(EXACT_PYPI);
	});

	test('конфиг — первый из списка, что есть среди файлов', () => {
		expect(yamllintConfig(['.yamllint.yaml', '.yamllint'])).toBe('.yamllint');
		expect(yamllintConfig(['.yamllint.yml'])).toBe('.yamllint.yml');
		expect(yamllintConfig(['.yamllint.yml', '.yamllint.yaml'])).toBe('.yamllint.yaml');
		expect(yamllintConfig([])).toBeUndefined();
		expect(yamllintConfig(['sub/.yamllint'])).toBeUndefined();
		expect(yamllintConfig(['apps/api/.yamllint', 'a.yml'])).toBeUndefined();
	});

	test('yamlFiles: .yaml и .yml по basename, регистр важен, порядок входа', () => {
		expect(yamlFiles(['a.yml', 'b/c.yaml', 'd.YML', 'e.yml.txt', '.f.yml'])).toStrictEqual([
			'a.yml',
			'b/c.yaml',
			'.f.yml',
		]);
	});
});

describe('parseYamllint', () => {
	test('код 0 и пустой stdout — нет находок', () => {
		expect(parseYamllint(run(''))).toStrictEqual([]);
	});

	test('warning при коде 0 — находка', () => {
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

	test('error при коде 1 — находка, путь без ведущего ./', () => {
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

	test('путь с двоеточием и сообщение со скобками', () => {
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

	test('порядок находок — порядок строк', () => {
		const out = './b.yml:5:1: [warning] w (truthy)\n./a.yml:2:1: [error] e (syntax)\n';
		const parsed = parseYamllint(run(out, { code: 1 }));
		if (!Array.isArray(parsed)) throw new Error(JSON.stringify(parsed));
		expect(parsed.map((v) => `${v.path}:${v.line}`)).toStrictEqual(['b.yml:5', 'a.yml:2']);
	});

	test('traceback Python — недоступность с последней строкой stderr', () => {
		const last = "FileNotFoundError: [Errno 2] No such file or directory: '.yamllint-ignores'";
		const err = `Traceback (most recent call last):\n  File "x.py", line 1, in <module>\n${last}\n`;
		expect(parseYamllint(run('', { code: 1, err }))).toStrictEqual({ unavailable: last });
	});

	test('ошибка uv — недоступность со строкой error:', () => {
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

	test('код 255 — недоступность со строкой stderr', () => {
		const err = "[Errno 2] No such file or directory: 'missing.yml'\n";
		expect(parseYamllint(run('', { code: 255, err }))).toStrictEqual({
			unavailable: "[Errno 2] No such file or directory: 'missing.yml'",
		});
	});

	test('код вне 0 и 1 без stderr — exited with <код>', () => {
		expect(parseYamllint(run('', { code: 2 }))).toStrictEqual({ unavailable: 'exited with 2' });
	});

	test('непустой stderr при коде 0 — недоступность', () => {
		expect(parseYamllint(run('', { err: 'warn: x\n' }))).toStrictEqual({ unavailable: 'warn: x' });
	});

	test('мусор в stdout — неожиданная форма', () => {
		expect(parseYamllint(run('garbage'))).toStrictEqual({
			unavailable: 'output has an unexpected shape: lines',
		});
	});

	test('код 1 только с warning и код 0 с error — несогласованность', () => {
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
	test('срезает YAMLLINT_CONFIG_FILE и только его', () => {
		const input = Object.freeze({ YAMLLINT_CONFIG_FILE: 'c', UV_OFFLINE: '1', PATH: '/bin' });
		expect(yamllintEnvironment(input)).toStrictEqual({ UV_OFFLINE: '1', PATH: '/bin' });
	});
});

describe('yamllintTool', () => {
	test('форма записи: бинарник — uv, версия в пометке — константа', () => {
		expect(yamllintTool.name).toBe('yamllint');
		expect(yamllintTool.place).toBe('copy');
		expect(yamllintTool.binary.proto).toBe('uv');
		expect(yamllintTool.binary.versionArgv).toStrictEqual(['--version']);
		expect(yamllintTool.binary.reportedVersion).toBe(YAMLLINT_VERSION);
		expect(yamllintTool.environment).toBe(yamllintEnvironment);
	});

	test('версия uv: первая строка uv <версия> (…)', () => {
		const { version } = yamllintTool.binary;
		expect(version('uv 0.13.9 (x86_64-unknown-linux-gnu)\n')).toBe('0.13.9');
		expect(version('uv 0.13.9\n')).toBe('0.13.9');
		expect(version('0.13.9\n')).toBeUndefined();
		expect(version('noise\nuv 0.13.9\n')).toBeUndefined();
	});

	test('precondition: без конфига среди файлов — недоступность', () => {
		expect(yamllintTool.precondition(['a.yml'])).toStrictEqual({
			unavailable: 'no yamllint config among tracked files (.yamllint)',
		});
		expect(yamllintTool.precondition(['a.yml', '.yamllint.yml'])).toBeUndefined();
	});

	test('argv: конфиг по порядку YAMLLINT_CONFIG_FILES; без конфига — бросает', () => {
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

	test('files — YAML по basename', () => {
		expect(yamllintTool.files({ root: '/r', files: ['a.yml', 'b.txt', 'c/d.yaml'] })).toStrictEqual(
			['a.yml', 'c/d.yaml'],
		);
	});
});
