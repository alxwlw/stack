import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { hadolintArgv, hadolintTool } from './guardrails-hadolint.ts';
import type { GuardrailRun, GuardrailToolModule } from './guardrails-tool.ts';
import { walkGuardrails } from './guardrails-walk.ts';
import { fakeGuardrailRunner, gitRepo, isolateGitConfig, repoDir, withTmpRoot } from './testkit.ts';
import {
	cleanMade,
	fakeTool,
	keyOf,
	made,
	names,
	OK,
	parts,
	ROOT_PINS,
	rowKey,
	walk,
	walkReal,
} from './testkit-walk.ts';

afterAll(cleanMade);

// Probe output that the entry parses: version 1.2.3, as in the pins of `walk`.
const BANNER = 'Haskell Dockerfile Linter 1.2.3\n';
const GIT = 'git ls-files -z';
const FIND = rowKey('proto', ['bin', 'hadolint']);
const PROBE = rowKey('/bin/hadolint', hadolintTool.binary.versionArgv);
const runKey = (set: string[]): string => rowKey('/bin/hadolint', hadolintArgv(set));
const DOCKER = 'FROM alpine:3.20\n';
const NO_FILES = { skipped: 'no files' } as const;
const tracked = (...paths: string[]): GuardrailRun => OK(paths.map((p) => `${p}\0`).join(''));
const finding = (path: string): string =>
	JSON.stringify([
		{ code: 'DL3025', column: 1, file: path, level: 'warning', line: 4, message: 'json notation' },
	]);
// The part read by finding('Dockerfile').
const FOUND = [
	{
		name: 'hadolint',
		part: {
			version: '1.2.3',
			files: 1,
			violations: [
				{ tool: 'hadolint', rule: 'DL3025', path: 'Dockerfile', line: 4, message: 'json notation' },
			],
		},
	},
];
// mkdtemp fails under /nonexistent: the directory suffix is random, the rest is the whole text.
const mkdtempFailure = (kind: string, prefix: string) => ({
	unavailable: expect.stringMatching(
		new RegExp(
			`^${kind}: ENOENT: no such file or directory, mkdtemp '/nonexistent/${prefix}[A-Za-z0-9]{6}'$`,
		),
	),
});
const toolsOf = (out: ReturnType<typeof walkGuardrails<string>>) => parts(out).tools;

describe('hadolint: run through the walk', () => {
	const probes = { hadolint: BANNER };

	test('the journal holds only its own calls', () => {
		walk(
			{
				files: { Dockerfile: DOCKER, 'app/web.Dockerfile': DOCKER, 'notes.md': '# n\n' },
				tools: [hadolintTool],
				probes,
				rows: { [runKey(['Dockerfile', 'app/web.Dockerfile'])]: OK('[]') },
			},
			({ calls }) => {
				expect(calls.map(keyOf)).toStrictEqual([
					'git ls-files -z',
					'proto bin hadolint',
					'/bin/hadolint --version',
					'/bin/hadolint -f json --no-fail -- Dockerfile app/web.Dockerfile',
				]);
			},
		);
	});

	test('cwd is a copy of tracked files only, HOME and XDG_CONFIG_HOME are a new empty directory', () => {
		const TRACKED = [
			'Dockerfile',
			'apps/api/Dockerfile.prod',
			'deploy/web.Dockerfile',
			'build/Dockerfile',
			'Dockerfile.dockerignore',
		];
		const set = TRACKED.slice(0, 4);
		let seen:
			| { cwd?: string; home?: string; xdg?: string; homeListing: string[]; list: string[] }
			| undefined;
		walk(
			{
				files: {
					...Object.fromEntries(TRACKED.map((p) => [p, DOCKER])),
					'local.Dockerfile': DOCKER,
					'.hadolint.yaml': 'ignored: [DL3025]\n',
				},
				tools: [hadolintTool],
				probes,
				rows: {
					[GIT]: tracked(...TRACKED),
					[runKey(set)]: (cwd, env) => {
						seen = {
							cwd,
							home: env.HOME,
							xdg: env.XDG_CONFIG_HOME,
							homeListing: readdirSync(env.HOME ?? '/nonexistent'),
							list: readdirSync(cwd ?? '/nonexistent').sort(),
						};
						return OK('[]');
					},
				},
			},
			({ out, tmp }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'hadolint', part: { version: '1.2.3', files: 4, violations: [] } },
				]);
				expect(seen?.cwd?.startsWith(join(tmp, 'stack-gitleaks-'))).toBe(true);
				expect(seen?.list).toStrictEqual([
					'Dockerfile',
					'Dockerfile.dockerignore',
					'apps',
					'build',
					'deploy',
				]);
				expect(seen?.home?.startsWith(join(tmp, 'stack-home-'))).toBe(true);
				expect(seen?.xdg).toBe(seen?.home);
				expect(seen?.homeListing).toStrictEqual([]);
				expect(readdirSync(tmp)).toStrictEqual([]);
			},
		);
	});

	test('environment adjustment: HADOLINT_* of the run do not reach the launches, the path comes from HADOLINT_BIN', () => {
		const ownRun = rowKey('/x/hl', hadolintArgv(['Dockerfile']));
		walk(
			{
				files: { Dockerfile: DOCKER },
				tools: [hadolintTool],
				env: {
					HADOLINT_IGNORE: 'DL3025',
					HADOLINT_FORMAT: 'tty',
					HADOLINT_BIN: '/x/hl',
					KEEP: 'kept',
				},
				rows: { '/x/hl --version': OK(BANNER), [ownRun]: OK(finding('Dockerfile')) },
			},
			({ out, calls, tmp }) => {
				expect(calls.map(keyOf)).toStrictEqual([GIT, '/x/hl --version', ownRun]);
				const home = calls[2]?.env.HOME ?? '';
				expect(home.startsWith(join(tmp, 'stack-home-'))).toBe(true);
				expect(calls.map((c) => c.env)).toStrictEqual([
					{ TMPDIR: tmp, KEEP: 'kept' },
					{ TMPDIR: tmp, KEEP: 'kept' },
					{ TMPDIR: tmp, KEEP: 'kept', HOME: home, XDG_CONFIG_HOME: home },
				]);
				expect(toolsOf(out)).toStrictEqual(FOUND);
			},
		);
	});

	test('the note is the version from the probe, files is the size of the set', () => {
		walk(
			{
				files: { Dockerfile: DOCKER, 'svc/api.Dockerfile': DOCKER, 'main.ts': 'x\n' },
				tools: [hadolintTool],
				probes,
				rows: { [runKey(['Dockerfile', 'svc/api.Dockerfile'])]: OK('[]') },
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'hadolint', part: { version: '1.2.3', files: 2, violations: [] } },
				]);
			},
		);
	});

	test('no Dockerfile: hadolint is neither looked up nor called', () => {
		walk({ files: { 'main.ts': 'x\n' }, tools: [hadolintTool], probes }, ({ out, calls }) => {
			expect(toolsOf(out)).toStrictEqual([{ name: 'hadolint', part: NO_FILES }]);
			expect(calls.map(keyOf)).toStrictEqual([GIT]);
		});
	});

	test('no hadolint pin: the part is unavailable, no lookup and no launch', () => {
		walk({ files: { Dockerfile: DOCKER }, tools: [hadolintTool], pins: [] }, ({ out, calls }) => {
			expect(toolsOf(out)).toStrictEqual([
				{ name: 'hadolint', part: { unavailable: '.prototools has no hadolint pin' } },
			]);
			expect(calls.map(keyOf)).toStrictEqual([GIT]);
		});
	});

	test('code 0, [] and a stderr line is unavailable; a warning finding gives violations', () => {
		const line = "Error parsing your config file in '/c/.hadolint.yaml': bad";
		const answer = (run: GuardrailRun) => ({
			files: { Dockerfile: DOCKER },
			tools: [hadolintTool],
			probes,
			rows: { [runKey(['Dockerfile'])]: run },
		});
		walk(answer({ code: 0, out: '[]', err: `${line}\n` }), ({ out }) => {
			expect(toolsOf(out)).toStrictEqual([{ name: 'hadolint', part: { unavailable: line } }]);
		});
		walk(answer(OK(finding('Dockerfile'))), ({ out }) => {
			expect(toolsOf(out)).toStrictEqual(FOUND);
		});
	});

	test('one hadolint entry creates the copy: cwd under the root, finding parsed, copy removed', () => {
		let cwd: string | undefined;
		walk(
			{
				files: { Dockerfile: DOCKER },
				tools: [hadolintTool],
				probes,
				rows: {
					[runKey(['Dockerfile'])]: (c) => {
						cwd = c;
						return OK(finding('Dockerfile'));
					},
				},
			},
			({ out, tmp }) => {
				expect(cwd?.startsWith(join(tmp, 'stack-gitleaks-'))).toBe(true);
				expect(toolsOf(out)).toStrictEqual(FOUND);
				expect(readdirSync(tmp)).toStrictEqual([]);
			},
		);
	});

	test('a copy failure gives part copy:, hadolint is not launched', () => {
		walk(
			{
				files: { Dockerfile: DOCKER },
				tools: [hadolintTool],
				probes,
				env: { TMPDIR: '/nonexistent' },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'hadolint', part: mkdtempFailure('copy', 'stack-gitleaks-') },
				]);
				expect(calls.map(keyOf)).toStrictEqual([GIT, FIND, PROBE]);
			},
		);
	});

	test('a HOME failure with the copy intact gives part home:, the entry before it is read, no exception', () => {
		const dir = repoDir({ 'a.first': 'x', Dockerfile: DOCKER });
		made.push(dir);
		const tools: GuardrailToolModule<string>[] = [
			fakeTool('first', { place: 'copy' }),
			hadolintTool,
		];
		withTmpRoot((tmp) => {
			// The root changes in the very env object the test gave the walk: the copy exists already, HOME does not yet.
			const env: NodeJS.ProcessEnv = { TMPDIR: tmp };
			let firstCwd: string | undefined;
			const fake = fakeGuardrailRunner({
				[GIT]: tracked('a.first', 'Dockerfile'),
				[rowKey('proto', ['bin', 'first'])]: OK('/bin/first\n'),
				[rowKey('/bin/first', ['--version'])]: OK('1.2.3\n'),
				[FIND]: OK('/bin/hadolint\n'),
				[PROBE]: OK(BANNER),
				[rowKey('/bin/first', ['a.first'])]: (cwd) => {
					firstCwd = cwd;
					env.TMPDIR = '/nonexistent';
					return OK('[]');
				},
			});
			const out = walkGuardrails(tools, {
				repoRoot: dir,
				prototools: names('first', 'hadolint'),
				port: { run: fake.run, env },
				prBase: { base: 'origin/main' },
			});
			expect(parts(out).tools).toStrictEqual([
				{ name: 'first', part: { version: '1.2.3', files: 1, violations: [] } },
				{ name: 'hadolint', part: mkdtempFailure('home', 'stack-home-') },
			]);
			expect(firstCwd?.startsWith(join(tmp, 'stack-gitleaks-'))).toBe(true);
			expect(fake.calls.map(keyOf)).toStrictEqual([
				GIT,
				'proto bin first',
				'/bin/first --version',
				'proto bin hadolint',
				'/bin/hadolint --version',
				'/bin/first a.first',
			]);
			expect(readdirSync(tmp)).toStrictEqual([]);
		});
	});

	test('the port throws mid-hadolint: the HOME directory and the copy are still removed', () => {
		const dir = repoDir({ Dockerfile: DOCKER });
		made.push(dir);
		withTmpRoot((tmp) => {
			let during: string[] = [];
			const fake = fakeGuardrailRunner({
				[GIT]: tracked('Dockerfile'),
				[FIND]: OK('/bin/hadolint\n'),
				[PROBE]: OK(BANNER),
				[runKey(['Dockerfile'])]: () => {
					during = readdirSync(tmp)
						.map((n) => n.replace(/[A-Za-z0-9]{6}$/, ''))
						.sort();
					throw new Error('boom');
				},
			});
			expect(() =>
				walkGuardrails([hadolintTool], {
					repoRoot: dir,
					prototools: names('hadolint'),
					port: { run: fake.run, env: { TMPDIR: tmp } },
					prBase: { base: 'origin/main' },
				}),
			).toThrow('boom');
			expect(during).toStrictEqual(['stack-gitleaks-', 'stack-home-']);
			expect(readdirSync(tmp)).toStrictEqual([]);
		});
	});

	describe('hadolint note on the copy uses repository paths', () => {
		const SHORT = "Error parsing your config file in  '.hadolint.yaml':";
		const broken = (path: string): GuardrailRun => ({
			code: 1,
			out: '',
			err: `Error parsing your config file in  '${path}/.hadolint.yaml':\\nAesonException "x"\n`,
		});
		const setup = (
			answer: (cwd: string | undefined) => GuardrailRun,
			env: NodeJS.ProcessEnv = {},
		) => ({
			files: { Dockerfile: DOCKER },
			tools: [hadolintTool],
			probes,
			env,
			rows: { [runKey(['Dockerfile'])]: answer },
		});

		test('the copy path (the call cwd) is replaced with the repository path', () => {
			walk(
				setup((cwd) => broken(cwd ?? '?')),
				({ out }) => {
					expect(toolsOf(out)).toStrictEqual([{ name: 'hadolint', part: { unavailable: SHORT } }]);
				},
			);
		});

		test('a bare copy directory in the reason becomes a dot', () => {
			walk(
				setup((cwd) => ({ code: 1, out: '', err: `cwd: ${cwd}\n` })),
				({ out }) => {
					expect(toolsOf(out)).toStrictEqual([
						{ name: 'hadolint', part: { unavailable: 'cwd: .' } },
					]);
				},
			);
		});

		test('TMPDIR through a symlink: the realpath of the copy contains the copy string, same result', () => {
			const base = mkdtempSync(join(tmpdir(), 'stack-link-'));
			// As on macOS: the copy is `<base>/tmp/X`, its realpath `<base>/private<base>/tmp/X` contains the copy string.
			mkdirSync(join(base, 'private', base, 'tmp'), { recursive: true });
			symlinkSync(join(base, 'private', base, 'tmp'), join(base, 'tmp'));
			let checked = false;
			try {
				walk(
					setup(
						(cwd) => {
							const copy = cwd ?? '?';
							const real = realpathSync(copy);
							expect(real).not.toBe(copy);
							expect(real.includes(copy)).toBe(true);
							checked = true;
							return broken(real);
						},
						{ TMPDIR: join(base, 'tmp') },
					),
					({ out }) => {
						expect(toolsOf(out)).toStrictEqual([
							{ name: 'hadolint', part: { unavailable: SHORT } },
						]);
					},
				);
				expect(checked).toBe(true);
			} finally {
				rmSync(base, { recursive: true, force: true });
			}
		});
	});
});

describe('real hadolint', () => {
	const TIMEOUT = 30_000;
	const DOCKERFILE = [
		'FROM alpine:3.20',
		'RUN adduser -D app',
		'USER app',
		'HEALTHCHECK CMD wget -q http://localhost/ || exit 1',
		'CMD node server.js',
		'',
	].join('\n');
	const TWO = ['DL3025 Dockerfile:4', 'DL3025 Dockerfile:5'];
	const dirs: string[] = [];
	let restoreGit = (): void => {};
	beforeAll(() => {
		restoreGit = isolateGitConfig();
	});
	afterAll(() => {
		restoreGit();
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	// The walk of [hadolint] on committed files: the walk builds cwd, HOME and argv; the root is empty afterwards.
	function lintRuns(files: Record<string, string>, env?: Record<string, string>) {
		const { dir, remote } = gitRepo(files);
		dirs.push(dir, remote);
		const { out, leftovers, runs } = walkReal(
			[hadolintTool],
			dir,
			env === undefined ? {} : { env },
		);
		expect(leftovers).toStrictEqual([]);
		const tools = parts(out).tools;
		expect(tools.map((t) => t.name)).toStrictEqual(['hadolint']);
		return { part: tools[0]?.part, runs };
	}
	const lint = (files: Record<string, string>, env?: Record<string, string>) =>
		lintRuns(files, env).part;
	// The part is read by the real hadolint of the root pin over the whole set; findings are "rule path:line".
	function hits(part: ReturnType<typeof lint>, files: number): string[] {
		if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
		const pin = ROOT_PINS.hadolint;
		if (pin === undefined) throw new Error('the root .prototools has no hadolint pin');
		expect([part.version, part.files]).toStrictEqual([pin, files]);
		return part.violations.map((v) => `${v.rule} ${v.path}:${v.line}`);
	}

	test(
		'without config: DL3025 on lines 4 and 5, info DL3066 does not pass the threshold',
		() => {
			expect(hits(lint({ Dockerfile: DOCKERFILE }), 1)).toStrictEqual(TWO);
		},
		TIMEOUT,
	);

	test(
		'the config failure-threshold does not change the set of findings',
		() => {
			const part = lint({ Dockerfile: DOCKERFILE, '.hadolint.yaml': 'failure-threshold: error\n' });
			expect(hits(part, 1)).toStrictEqual(TWO);
		},
		TIMEOUT,
	);

	test(
		'an override to info and ignored silence a finding',
		() => {
			const override = lint({
				Dockerfile: DOCKERFILE,
				'.hadolint.yaml': 'override:\n  info: [DL3025]\n',
			});
			expect(hits(override, 1)).toStrictEqual([]);
			const ignored = lint({ Dockerfile: DOCKERFILE, '.hadolint.yaml': 'ignored: [DL3025]\n' });
			expect(hits(ignored, 1)).toStrictEqual([]);
		},
		TIMEOUT,
	);

	test(
		'broken config YAML is unavailable, not a run with the default config',
		() => {
			// hadolint 2.15.1 prints the message as one line in Haskell quotes (`"Error parsing …\n…"`)
			// with the path in the copy; the note runs up to the literal `\n`, in repository paths.
			const { part, runs } = lintRuns({
				Dockerfile: DOCKERFILE,
				'.hadolint.yaml': 'ignored: [DL3025\n',
			});
			expect(part).toStrictEqual({
				unavailable: expect.stringMatching(
					/^"?Error parsing your config file in {2}'\.hadolint\.yaml':$/,
				),
			});
			expect(runs.map((r) => r.argv)).toStrictEqual([
				['ls-files', '-z'],
				['--version'],
				['-f', 'json', '--no-fail', '--', 'Dockerfile'],
			]);
			// The message is only in stderr. hadolint 2.17.0 exits with 0 here, that is why the parser reads stderr on
			// code 0; 2.20.0 exits with 1. The result above is the same for both.
			expect(runs.slice(0, 2).map((r) => r.code)).toStrictEqual([0, 0]);
			expect(runs.at(-1)?.code).toBeOneOf([0, 1]);
			expect(runs.at(-1)?.err).toMatch(/^"?Error parsing your config file in /);
		},
		TIMEOUT,
	);

	test(
		'HADOLINT_IGNORE and HADOLINT_FORMAT=tty in the run environment have no effect',
		() => {
			const part = lint(
				{ Dockerfile: DOCKERFILE },
				{ HADOLINT_IGNORE: 'DL3025', HADOLINT_FORMAT: 'tty' },
			);
			expect(hits(part, 1)).toStrictEqual(TWO);
		},
		TIMEOUT,
	);

	test(
		'a config in HOME and XDG_CONFIG_HOME of the run environment has no effect',
		() => {
			// Both places where hadolint looks for a user config silence DL3025; the launch does not see them.
			const user = mkdtempSync(join(tmpdir(), 'stack-user-'));
			dirs.push(user);
			mkdirSync(join(user, 'xdg'));
			writeFileSync(join(user, '.hadolint.yaml'), 'ignored: [DL3025]\n');
			writeFileSync(join(user, 'xdg', 'hadolint.yaml'), 'ignored: [DL3025]\n');
			const part = lint(
				{ Dockerfile: DOCKERFILE },
				{ HOME: user, XDG_CONFIG_HOME: join(user, 'xdg') },
			);
			expect(hits(part, 1)).toStrictEqual(TWO);
		},
		TIMEOUT,
	);

	test(
		'names starting with a hyphen and containing a space are parsed as paths',
		() => {
			const part = lint({ '-x.Dockerfile': DOCKERFILE, 'with space.Dockerfile': DOCKERFILE });
			expect(hits(part, 2)).toStrictEqual([
				'DL3025 -x.Dockerfile:4',
				'DL3025 -x.Dockerfile:5',
				'DL3025 with space.Dockerfile:4',
				'DL3025 with space.Dockerfile:5',
			]);
		},
		TIMEOUT,
	);
});
