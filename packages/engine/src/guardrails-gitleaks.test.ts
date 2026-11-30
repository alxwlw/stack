import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import {
	copyTracked,
	gitleaksDirArgv,
	gitleaksEnvironment,
	gitleaksGitArgv,
	gitleaksTool,
	parseGitleaks,
} from './guardrails-gitleaks.ts';
import type { GuardrailRun } from './guardrails-tool.ts';
import { repoDir, withTmpRoot } from './testkit.ts';

// 64 hex собираются во время выполнения, поэтому eth-правило канона не видит их в исходнике; в имени
// нет слов key, secret, token, которые ищет generic-api-key из правил по умолчанию.
const HEX = '0123456789abcdef'.repeat(4);

const DESCRIPTION = 'Ethereum private key (32 bytes hex, with or without 0x prefix)';

const FLAGS = [
	'--redact',
	'--no-banner',
	'--no-color',
	'--log-level',
	'info',
	'--exit-code',
	'3',
	'--report-format',
	'json',
	'--report-path',
	'-',
];

describe('аргументы', () => {
	test('dir: один каталог в cwd и зафиксированные флаги', () => {
		expect(gitleaksDirArgv()).toStrictEqual(['dir', ...FLAGS, '.']);
	});

	test('git: диапазон, конфиг по флагу и корень последним', () => {
		expect(gitleaksGitArgv('/r', 'abc..HEAD', true)).toStrictEqual([
			'git',
			...FLAGS,
			'--log-opts=abc..HEAD',
			'--config',
			'.gitleaks.toml',
			'/r',
		]);
		expect(gitleaksGitArgv('/r', 'abc..HEAD', false)).toStrictEqual([
			'git',
			...FLAGS,
			'--log-opts=abc..HEAD',
			'/r',
		]);
	});
});

// Полный отчёт 8.30.1: 18 полей; Secret и Match с --redact — REDACTED.
function fullItem(over: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		RuleID: 'eth-private-key-no-prefix',
		Description: DESCRIPTION,
		StartLine: 1,
		EndLine: 1,
		StartColumn: 1,
		EndColumn: 80,
		Match: 'REDACTED',
		Secret: 'REDACTED',
		File: 'src/a.ts',
		SymlinkFile: '',
		Commit: '',
		Entropy: 3.5,
		Author: '',
		Email: '',
		Date: '',
		Message: '',
		Tags: [],
		Fingerprint: 'src/a.ts:eth-private-key-no-prefix:1',
		...over,
	};
}

const info = '3:45PM INF scanned ~6 bytes (6 bytes) in 2.18ms\n3:45PM INF no leaks found\n';

describe('parseGitleaks', () => {
	test('код 0 и [] — чисто', () => {
		expect(parseGitleaks({ code: 0, out: '[]\n', err: info })).toStrictEqual([]);
	});

	test('код 0, [] и ERR от git — недоступность с первой ERR-строкой', () => {
		const err =
			"3:45PM ERR [git] fatal: ambiguous argument 'origin/nope..HEAD': unknown revision or path not in the working tree.\n" +
			'3:45PM ERR error="stderr is not empty"\n3:45PM INF 0 commits scanned.\n3:45PM INF no leaks found\n';
		expect(parseGitleaks({ code: 0, out: '[]', err })).toStrictEqual({
			unavailable:
				"ERR [git] fatal: ambiguous argument 'origin/nope..HEAD': unknown revision or path not in the working tree.",
		});
	});

	test('пустой диапазон и WRN — не сбой', () => {
		expect(
			parseGitleaks({ code: 0, out: '[]', err: '3:45PM INF 0 commits scanned.\n' }),
		).toStrictEqual([]);
		expect(
			parseGitleaks({ code: 0, out: '[]', err: '3:45PM WRN leaks found: 0\n3:45PM INF x\n' }),
		).toStrictEqual([]);
	});

	test('FTL с ANSI при коде 1 — недоступность без цвета', () => {
		const err =
			'\x1b[90m3:45PM\x1b[0m \x1b[31mFTL\x1b[0m unable to load gitleaks config, err: While parsing config: toml: expected character ]\n';
		expect(parseGitleaks({ code: 1, out: '', err })).toStrictEqual({
			unavailable:
				'FTL unable to load gitleaks config, err: While parsing config: toml: expected character ]',
		});
	});

	test('код 2: строка panic, а не первая строка stderr', () => {
		const err = [
			'WARNING: All log messages before absl::InitializeLog() is called are written to STDERR',
			"E0000 00:00:1 re2.cc:237] Error parsing '(': missing )",
			'panic: regexp: Compile(`(`): error parsing regexp: missing closing ): `(`',
			'goroutine 1 [running]:',
		].join('\n');
		expect(parseGitleaks({ code: 2, out: '', err })).toStrictEqual({
			unavailable: 'panic: regexp: Compile(`(`): error parsing regexp: missing closing ): `(`',
		});
	});

	test('код 126 без panic — первая строка stderr', () => {
		expect(
			parseGitleaks({ code: 126, out: '', err: 'Error: unknown flag: --bogus\nUsage: x\n' }),
		).toStrictEqual({ unavailable: 'Error: unknown flag: --bogus' });
	});

	test('код 3 с полным элементом — пять полей и ничего больше', () => {
		expect(parseGitleaks({ code: 3, out: JSON.stringify([fullItem()]), err: info })).toStrictEqual([
			{
				rule: 'eth-private-key-no-prefix',
				path: 'src/a.ts',
				line: 1,
				commit: '',
				description: DESCRIPTION,
			},
		]);
	});

	test('значение секрета из Secret, Match и Message в результат не попадает', () => {
		const raw = `ETH_PRIV=0x${HEX}`;
		const out = JSON.stringify([fullItem({ Secret: raw, Match: raw, Message: raw })]);
		const found = parseGitleaks({ code: 3, out, err: '' });
		expect(Array.isArray(found)).toBe(true);
		expect(JSON.stringify(found)).not.toContain(HEX);
	});

	test('код 3 и [] — расхождение; код 0 и находки — расхождение', () => {
		expect(parseGitleaks({ code: 3, out: '[]', err: '' })).toStrictEqual({
			unavailable: 'exited with 3 and reported nothing',
		});
		expect(parseGitleaks({ code: 0, out: JSON.stringify([fullItem()]), err: '' })).toStrictEqual({
			unavailable: 'exited with 0 and reported findings',
		});
	});

	test('не JSON и неверная форма', () => {
		expect(parseGitleaks({ code: 0, out: 'x', err: '' })).toStrictEqual({
			unavailable: 'output is not JSON',
		});
		const shape = { unavailable: 'output has an unexpected shape: findings' };
		expect(parseGitleaks({ code: 0, out: '{}', err: '' })).toStrictEqual(shape);
		const { StartLine: _drop, ...noLine } = fullItem();
		expect(parseGitleaks({ code: 3, out: JSON.stringify([noLine]), err: '' })).toStrictEqual(shape);
		expect(parseGitleaks({ code: 3, out: '[null]', err: '' })).toStrictEqual(shape);
	});

	test.each(['RuleID', 'File', 'Description', 'Commit', 'StartLine'])(
		'элемент без поля %s и с числом вместо него — неверная форма',
		(field) => {
			const shape = { unavailable: 'output has an unexpected shape: findings' };
			const { [field]: _drop, ...without } = fullItem();
			expect(parseGitleaks({ code: 3, out: JSON.stringify([without]), err: '' })).toStrictEqual(
				shape,
			);
			const wrong = field === 'StartLine' ? 'x' : 7;
			const out = JSON.stringify([fullItem({ [field]: wrong })]);
			expect(parseGitleaks({ code: 3, out, err: '' })).toStrictEqual(shape);
		},
	);
});

function listAll(dir: string, prefix = ''): string[] {
	const found: string[] = [];
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (e.isDirectory()) found.push(...listAll(join(dir, e.name), `${prefix}${e.name}/`));
		else found.push(`${prefix}${e.name}`);
	}
	return found;
}

const copies = (dir: string): string[] =>
	readdirSync(dir).filter((n) => n.startsWith('stack-gitleaks-'));

describe('copyTracked', () => {
	const made: string[] = [];
	afterAll(() => {
		for (const d of made) rmSync(d, { recursive: true, force: true });
	});

	test('ровно перечисленные файлы с содержимым, в новом каталоге под корнем окружения', () => {
		const names = ['a.ts', 'dir/b c.ts', 'файл.ts', '-x.ts', 'deep/er/z.ts'];
		const src = repoDir({ ...Object.fromEntries(names.map((n) => [n, `c:${n}`])), 'skip.ts': 's' });
		made.push(src);
		withTmpRoot((tmp) => {
			const r = copyTracked(src, names, { TMPDIR: tmp });
			if ('unavailable' in r) throw new Error(r.unavailable);
			made.push(r.dir);
			expect(r.dir.startsWith(join(tmp, 'stack-gitleaks-'))).toBe(true);
			expect(listAll(r.dir).sort()).toStrictEqual([...names].sort());
			for (const n of names) expect(readFileSync(join(r.dir, n), 'utf8')).toBe(`c:${n}`);
		});
	});

	test('корень окружения недоступен — unavailable, а не исключение', () => {
		const src = repoDir({ 'a.ts': 'a' });
		made.push(src);
		const r = copyTracked(src, ['a.ts'], { TMPDIR: '/nonexistent' });
		if ('dir' in r) made.push(r.dir);
		expect('unavailable' in r && r.unavailable.startsWith('copy: ')).toBe(true);
	});

	test('нет файла — unavailable с путём и без нового каталога', () => {
		const src = repoDir({ 'a.ts': 'a' });
		made.push(src);
		withTmpRoot((tmp) => {
			const before = copies(tmp);
			const r = copyTracked(src, ['a.ts', 'gone.ts'], { TMPDIR: tmp });
			expect('unavailable' in r && r.unavailable.startsWith('copy gone.ts: ')).toBe(true);
			expect(copies(tmp)).toStrictEqual(before);
		});
	});
});

const NEUTRAL = (from: number) => ({
	[`GIT_CONFIG_KEY_${from}`]: 'color.ui',
	[`GIT_CONFIG_VALUE_${from}`]: 'never',
	[`GIT_CONFIG_KEY_${from + 1}`]: 'color.diff',
	[`GIT_CONFIG_VALUE_${from + 1}`]: 'never',
	[`GIT_CONFIG_KEY_${from + 2}`]: 'format.pretty',
	[`GIT_CONFIG_VALUE_${from + 2}`]: 'medium',
	[`GIT_CONFIG_KEY_${from + 3}`]: 'log.date',
	[`GIT_CONFIG_VALUE_${from + 3}`]: 'default',
	[`GIT_CONFIG_KEY_${from + 4}`]: 'log.abbrevCommit',
	[`GIT_CONFIG_VALUE_${from + 4}`]: 'false',
});

describe('gitleaksEnvironment', () => {
	test('конфиги убраны, пять пар с нуля', () => {
		const input = Object.freeze({
			GITLEAKS_CONFIG: 'a',
			GITLEAKS_CONFIG_TOML: 'b',
			GITLEAKS_BIN: '/x/gl',
			PATH: '/bin',
		});
		expect(gitleaksEnvironment(input)).toStrictEqual({
			GITLEAKS_BIN: '/x/gl',
			PATH: '/bin',
			GIT_CONFIG_COUNT: '5',
			...NEUTRAL(0),
		});
	});

	test('уже заданная пара сохраняется, пять пар дописаны после неё', () => {
		const input = Object.freeze({
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: 'acme.key',
			GIT_CONFIG_VALUE_0: 'x',
		});
		expect(gitleaksEnvironment(input)).toStrictEqual({
			GIT_CONFIG_COUNT: '6',
			GIT_CONFIG_KEY_0: 'acme.key',
			GIT_CONFIG_VALUE_0: 'x',
			...NEUTRAL(1),
		});
	});

	test.each(['abc', '-1', ''])(
		'GIT_CONFIG_COUNT=%j не число или меньше нуля: счёт с нуля',
		(bad) => {
			const input = Object.freeze({ GIT_CONFIG_COUNT: bad });
			expect(gitleaksEnvironment(input)).toStrictEqual({ GIT_CONFIG_COUNT: '5', ...NEUTRAL(0) });
		},
	);
});

describe('gitleaksTool', () => {
	const run = (code: number, out: string, err = ''): GuardrailRun => ({ code, out, err });
	const SHA = 'a'.repeat(40);

	test('форма записи', () => {
		expect(gitleaksTool.name).toBe('gitleaks');
		expect(gitleaksTool.place).toBe('copy');
		expect(gitleaksTool.binary.proto).toBe('gitleaks');
		expect(gitleaksTool.binary.versionArgv).toStrictEqual(['version']);
		expect(gitleaksTool.environment).toBe(gitleaksEnvironment);
		expect(gitleaksTool.follow.label).toBe('gitleaks commits');
	});

	test('версия: голая первая строка; вывод `--version` не принимается', () => {
		const { version } = gitleaksTool.binary;
		expect(version('8.30.1\n')).toBe('8.30.1');
		expect(version('gitleaks version 8.30.1\n')).toBeUndefined();
		expect(version('garbage\n')).toBeUndefined();
	});

	test('files — все файлы новым массивом, argv — скан каталога', () => {
		const files = ['a', 'b'];
		const got = gitleaksTool.files({ root: '/r', files });
		expect(got).toStrictEqual(['a', 'b']);
		expect(got).not.toBe(files);
		expect(gitleaksTool.argv()).toStrictEqual(gitleaksDirArgv());
	});

	test('parse: находка без описания — secret detected; недоступность как у parseGitleaks', () => {
		const out = JSON.stringify([
			fullItem({ Description: '', RuleID: 'r1', File: 'f.txt', StartLine: 4 }),
		]);
		expect(gitleaksTool.parse(run(3, out))).toStrictEqual([
			{ tool: 'gitleaks', rule: 'r1', path: 'f.txt', line: 4, message: 'secret detected' },
		]);
		expect(gitleaksTool.parse(run(3, 'x'))).toStrictEqual({
			unavailable: 'output is not JSON',
		});
	});

	describe('follow', () => {
		function fakes(mergeBaseRun: GuardrailRun, gitRun: GuardrailRun = run(0, '[]')) {
			const calls: string[][] = [];
			return {
				calls,
				launch: (cmd: string, argv: string[]) => {
					calls.push(['launch', cmd, ...argv]);
					return gitRun;
				},
				launchAtRoot: (cmd: string, argv: string[]) => {
					calls.push(['root', cmd, ...argv]);
					return mergeBaseRun;
				},
			};
		}
		const input = (
			f: ReturnType<typeof fakes>,
			prBase: Parameters<typeof gitleaksTool.follow.run>[0]['prBase'],
			files: string[] = [],
		) => ({
			root: '/repo',
			files,
			prBase,
			bin: '/x/gl',
			launch: f.launch,
			launchAtRoot: f.launchAtRoot,
		});

		test('пропуск и недоступность базы возвращаются как есть, без вызовов', () => {
			const f = fakes(run(0, SHA));
			expect(gitleaksTool.follow.run(input(f, { skipped: 'not a pull request' }))).toStrictEqual({
				skipped: 'not a pull request',
			});
			expect(gitleaksTool.follow.run(input(f, { unavailable: 'x' }))).toStrictEqual({
				unavailable: 'x',
			});
			expect(f.calls).toStrictEqual([]);
		});

		test('merge-base в корне, затем скан диапазона в копии; находка с коммитом', () => {
			const commit = 'b'.repeat(40);
			const f = fakes(
				run(0, `${SHA}\n`),
				run(
					3,
					JSON.stringify([
						fullItem({
							Description: 'D',
							Commit: commit,
							RuleID: 'r1',
							File: 'f.txt',
							StartLine: 4,
						}),
					]),
				),
			);
			const got = gitleaksTool.follow.run(input(f, { base: 'origin/main' }, ['.gitleaks.toml']));
			expect(f.calls).toStrictEqual([
				['root', 'git', 'merge-base', 'origin/main', 'HEAD'],
				['launch', '/x/gl', ...gitleaksGitArgv('/repo', `${SHA}..HEAD`, true)],
			]);
			expect(got).toStrictEqual({
				heading: `${SHA.slice(0, 12)}..HEAD`,
				violations: [
					{
						tool: 'gitleaks',
						rule: 'r1',
						path: 'f.txt',
						line: 4,
						message: `D (commit ${commit.slice(0, 12)})`,
					},
				],
			});
		});

		test('без конфига среди файлов — запуск без --config', () => {
			const f = fakes(run(0, SHA));
			gitleaksTool.follow.run(input(f, { base: 'origin/main' }));
			expect(f.calls[1]).toStrictEqual([
				'launch',
				'/x/gl',
				...gitleaksGitArgv('/repo', `${SHA}..HEAD`, false),
			]);
		});

		test('сбой merge-base и не-sha — недоступность, скан не зван', () => {
			const a = fakes(run(128, '', 'fatal: x'));
			expect(gitleaksTool.follow.run(input(a, { base: 'origin/main' }))).toStrictEqual({
				unavailable: 'git merge-base origin/main HEAD: fatal: x',
			});
			expect(a.calls.length).toBe(1);
			const b = fakes(run(0, 'nope\n'));
			expect(gitleaksTool.follow.run(input(b, { base: 'origin/main' }))).toStrictEqual({
				unavailable: 'git merge-base origin/main HEAD printed no commit',
			});
			expect(b.calls.length).toBe(1);
		});
	});
});
