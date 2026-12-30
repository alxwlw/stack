import { describe, expect, test } from 'bun:test';

import {
	gitleaksDirArgv,
	gitleaksEnvironment,
	gitleaksGitArgv,
	gitleaksTool,
	mergeBase,
	mergeBaseArgv,
	parseGitleaks,
} from './guardrails-gitleaks.ts';
import type { GuardrailRun } from './guardrails-tool.ts';

// The 64 hex characters are assembled at run time, so the eth rule of the canon does not see them in the source; the name
// has none of the words key, secret, token that generic-api-key from the default rules looks for.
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

describe('arguments', () => {
	test('dir: one directory in cwd and the fixed flags', () => {
		expect(gitleaksDirArgv()).toStrictEqual(['dir', ...FLAGS, '.']);
	});

	test('git: the range, the config by flag and the root last', () => {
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

// The full 8.30.1 report: 18 fields; Secret and Match with --redact are REDACTED.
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
	test('code 0 and [] is clean', () => {
		expect(parseGitleaks({ code: 0, out: '[]\n', err: info })).toStrictEqual([]);
	});

	test('code 0, [] and ERR from git is unavailable with the first ERR line', () => {
		const err =
			"3:45PM ERR [git] fatal: ambiguous argument 'origin/nope..HEAD': unknown revision or path not in the working tree.\n" +
			'3:45PM ERR error="stderr is not empty"\n3:45PM INF 0 commits scanned.\n3:45PM INF no leaks found\n';
		expect(parseGitleaks({ code: 0, out: '[]', err })).toStrictEqual({
			unavailable:
				"ERR [git] fatal: ambiguous argument 'origin/nope..HEAD': unknown revision or path not in the working tree.",
		});
	});

	test('an empty range and WRN are not a failure', () => {
		expect(
			parseGitleaks({ code: 0, out: '[]', err: '3:45PM INF 0 commits scanned.\n' }),
		).toStrictEqual([]);
		expect(
			parseGitleaks({ code: 0, out: '[]', err: '3:45PM WRN leaks found: 0\n3:45PM INF x\n' }),
		).toStrictEqual([]);
	});

	test('FTL with ANSI on code 1 is unavailable without colour', () => {
		const err =
			'\x1b[90m3:45PM\x1b[0m \x1b[31mFTL\x1b[0m unable to load gitleaks config, err: While parsing config: toml: expected character ]\n';
		expect(parseGitleaks({ code: 1, out: '', err })).toStrictEqual({
			unavailable:
				'FTL unable to load gitleaks config, err: While parsing config: toml: expected character ]',
		});
	});

	test('code 2: the panic line, not the first stderr line', () => {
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

	test('code 126 without panic gives the first stderr line', () => {
		expect(
			parseGitleaks({ code: 126, out: '', err: 'Error: unknown flag: --bogus\nUsage: x\n' }),
		).toStrictEqual({ unavailable: 'Error: unknown flag: --bogus' });
	});

	test('code 3 with a full item gives five fields and nothing more', () => {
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

	test('the secret value from Secret, Match and Message never reaches the result', () => {
		const raw = `ETH_PRIV=0x${HEX}`;
		const out = JSON.stringify([fullItem({ Secret: raw, Match: raw, Message: raw })]);
		const found = parseGitleaks({ code: 3, out, err: '' });
		expect(Array.isArray(found)).toBe(true);
		expect(JSON.stringify(found)).not.toContain(HEX);
	});

	test('code 3 and [] is a mismatch; code 0 with findings is a mismatch', () => {
		expect(parseGitleaks({ code: 3, out: '[]', err: '' })).toStrictEqual({
			unavailable: 'exited with 3 and reported nothing',
		});
		expect(parseGitleaks({ code: 0, out: JSON.stringify([fullItem()]), err: '' })).toStrictEqual({
			unavailable: 'exited with 0 and reported findings',
		});
	});

	test('not JSON and a wrong shape', () => {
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
		'an item without field %s and with a number instead of it is a wrong shape',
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
	test('configs removed, five pairs from zero', () => {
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

	test('an already set pair is kept, the five pairs are appended after it', () => {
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
		'GIT_CONFIG_COUNT=%j not a number or below zero: the count starts at zero',
		(bad) => {
			const input = Object.freeze({ GIT_CONFIG_COUNT: bad });
			expect(gitleaksEnvironment(input)).toStrictEqual({ GIT_CONFIG_COUNT: '5', ...NEUTRAL(0) });
		},
	);
});

describe('gitleaksTool', () => {
	const run = (code: number, out: string, err = ''): GuardrailRun => ({ code, out, err });
	const SHA = 'a'.repeat(40);

	test('the shape of the entry', () => {
		expect(gitleaksTool.name).toBe('gitleaks');
		expect(gitleaksTool.place).toBe('copy');
		expect(gitleaksTool.binary.proto).toBe('gitleaks');
		expect(gitleaksTool.binary.versionArgv).toStrictEqual(['version']);
		expect(gitleaksTool.environment).toBe(gitleaksEnvironment);
		expect(gitleaksTool.follow.label).toBe('gitleaks commits');
	});

	test('version: a bare first line; `--version` output is not accepted', () => {
		const { version } = gitleaksTool.binary;
		expect(version('8.30.1\n')).toBe('8.30.1');
		expect(version('gitleaks version 8.30.1\n')).toBeUndefined();
		expect(version('garbage\n')).toBeUndefined();
	});

	test('files: all files in a new array, argv: a directory scan', () => {
		const files = ['a', 'b'];
		const got = gitleaksTool.files({ root: '/r', files });
		expect(got).toStrictEqual(['a', 'b']);
		expect(got).not.toBe(files);
		expect(gitleaksTool.argv()).toStrictEqual(gitleaksDirArgv());
	});

	test('parse: a finding without description gives secret detected; unavailability as in parseGitleaks', () => {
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

		test('a skipped or unavailable base is returned as is, with no calls', () => {
			const f = fakes(run(0, SHA));
			expect(gitleaksTool.follow.run(input(f, { skipped: 'not a pull request' }))).toStrictEqual({
				skipped: 'not a pull request',
			});
			expect(gitleaksTool.follow.run(input(f, { unavailable: 'x' }))).toStrictEqual({
				unavailable: 'x',
			});
			expect(f.calls).toStrictEqual([]);
		});

		test('merge-base in the root, then a range scan in the copy; a finding with a commit', () => {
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

		test('no config among the files: the launch has no --config', () => {
			const f = fakes(run(0, SHA));
			gitleaksTool.follow.run(input(f, { base: 'origin/main' }));
			expect(f.calls[1]).toStrictEqual([
				'launch',
				'/x/gl',
				...gitleaksGitArgv('/repo', `${SHA}..HEAD`, false),
			]);
		});

		test('a merge-base failure and a non-sha are unavailable, the scan is not called', () => {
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

describe('mergeBase', () => {
	const SHA = 'ab'.repeat(20);
	const SHA256_COMMIT = 'cd'.repeat(32);
	const run = (over: Partial<GuardrailRun>): GuardrailRun => ({
		code: 0,
		out: '',
		err: '',
		...over,
	});
	test('arguments', () => {
		expect(mergeBaseArgv('origin/main')).toStrictEqual(['merge-base', 'origin/main', 'HEAD']);
	});
	test('sha1 and sha256 from stdout', () => {
		expect(mergeBase(run({ out: `${SHA}\n` }), 'origin/main')).toBe(SHA);
		expect(mergeBase(run({ out: `${SHA256_COMMIT}\n` }), 'origin/main')).toBe(SHA256_COMMIT);
	});
	test('code 1 without stderr gives exited with 1', () => {
		expect(mergeBase(run({ code: 1 }), 'origin/main')).toStrictEqual({
			unavailable: 'git merge-base origin/main HEAD: exited with 1',
		});
	});
	test('code 128 gives the first stderr line', () => {
		expect(
			mergeBase(
				run({ code: 128, err: 'fatal: Not a valid object name origin/gone\n' }),
				'origin/gone',
			),
		).toStrictEqual({
			unavailable: 'git merge-base origin/gone HEAD: fatal: Not a valid object name origin/gone',
		});
	});
	test('a non-sha in stdout', () => {
		for (const out of ['x\n', '', `${SHA}0\n`, `${SHA.toUpperCase()}\n`]) {
			expect(mergeBase(run({ out }), 'origin/main')).toStrictEqual({
				unavailable: 'git merge-base origin/main HEAD printed no commit',
			});
		}
	});
});
