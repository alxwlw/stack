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

// Вывод пробы, который разбирает запись: версия 1.2.3, как у пинов `walk`.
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
// Часть, прочитанная по finding('Dockerfile').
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
// Сбой mkdtemp под /nonexistent: суффикс каталога случайный, остальное — текст целиком.
const mkdtempFailure = (kind: string, prefix: string) => ({
	unavailable: expect.stringMatching(
		new RegExp(
			`^${kind}: ENOENT: no such file or directory, mkdtemp '/nonexistent/${prefix}[A-Za-z0-9]{6}'$`,
		),
	),
});
const toolsOf = (out: ReturnType<typeof walkGuardrails<string>>) => parts(out).tools;

describe('hadolint: запуск через обход', () => {
	const probes = { hadolint: BANNER };

	test('журнал — только свои вызовы', () => {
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

	test('cwd в копии только отслеживаемых файлов, HOME и XDG_CONFIG_HOME — новый пустой каталог', () => {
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

	test('поправка окружения: HADOLINT_* прогона не доходят до запусков, путь — из HADOLINT_BIN', () => {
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

	test('пометка — версия из пробы, files — размер набора', () => {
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

	test('Dockerfile нет — hadolint не ищется и не зовётся', () => {
		walk({ files: { 'main.ts': 'x\n' }, tools: [hadolintTool], probes }, ({ out, calls }) => {
			expect(toolsOf(out)).toStrictEqual([{ name: 'hadolint', part: NO_FILES }]);
			expect(calls.map(keyOf)).toStrictEqual([GIT]);
		});
	});

	test('нет пина hadolint — часть недоступна, поиска и запуска нет', () => {
		walk({ files: { Dockerfile: DOCKER }, tools: [hadolintTool], pins: [] }, ({ out, calls }) => {
			expect(toolsOf(out)).toStrictEqual([
				{ name: 'hadolint', part: { unavailable: '.prototools has no hadolint pin' } },
			]);
			expect(calls.map(keyOf)).toStrictEqual([GIT]);
		});
	});

	test('код 0, [] и строка в stderr — недоступность; находка warning — violations', () => {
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

	test('копию создаёт одна запись hadolint: cwd под корнем, находка разобрана, копия удалена', () => {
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

	test('сбой копии — часть copy:, запуска hadolint нет', () => {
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

	test('сбой HOME при целой копии — часть home:, запись до него прочитана, исключения нет', () => {
		const dir = repoDir({ 'a.first': 'x', Dockerfile: DOCKER });
		made.push(dir);
		const tools: GuardrailToolModule<string>[] = [
			fakeTool('first', { place: 'copy' }),
			hadolintTool,
		];
		withTmpRoot((tmp) => {
			// Корень меняется в том объекте окружения, который тест отдал обходу: копия уже создана, HOME — нет.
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

	test('порт бросил посреди hadolint — каталог HOME и копия всё равно удалены', () => {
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

	describe('пометка hadolint по копии — пути репозитория', () => {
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

		test('путь копии (cwd вызова) заменён на путь репозитория', () => {
			walk(
				setup((cwd) => broken(cwd ?? '?')),
				({ out }) => {
					expect(toolsOf(out)).toStrictEqual([{ name: 'hadolint', part: { unavailable: SHORT } }]);
				},
			);
		});

		test('голый каталог копии в причине — точка', () => {
			walk(
				setup((cwd) => ({ code: 1, out: '', err: `cwd: ${cwd}\n` })),
				({ out }) => {
					expect(toolsOf(out)).toStrictEqual([
						{ name: 'hadolint', part: { unavailable: 'cwd: .' } },
					]);
				},
			);
		});

		test('TMPDIR через символическую ссылку: realpath копии содержит строку копии — тот же результат', () => {
			const base = mkdtempSync(join(tmpdir(), 'stack-link-'));
			// Как macOS: копия `<base>/tmp/X`, её realpath `<base>/private<base>/tmp/X` содержит строку копии.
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

describe('настоящий hadolint', () => {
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

	// Обход [hadolint] на закоммиченных файлах: cwd, HOME и argv собирает обход; корень после него пуст.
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
	// Часть прочитана настоящим hadolint пина корня по всему набору; находки — «правило путь:строка».
	function hits(part: ReturnType<typeof lint>, files: number): string[] {
		if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
		const pin = ROOT_PINS.hadolint;
		if (pin === undefined) throw new Error('.prototools корня без пина hadolint');
		expect([part.version, part.files]).toStrictEqual([pin, files]);
		return part.violations.map((v) => `${v.rule} ${v.path}:${v.line}`);
	}

	test(
		'без конфига: DL3025 на строках 4 и 5, info DL3066 порог не проходит',
		() => {
			expect(hits(lint({ Dockerfile: DOCKERFILE }), 1)).toStrictEqual(TWO);
		},
		TIMEOUT,
	);

	test(
		'failure-threshold конфига состав находок не меняет',
		() => {
			const part = lint({ Dockerfile: DOCKERFILE, '.hadolint.yaml': 'failure-threshold: error\n' });
			expect(hits(part, 1)).toStrictEqual(TWO);
		},
		TIMEOUT,
	);

	test(
		'override до info и ignored гасят находку',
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
		'битый YAML конфига — недоступность, а не прогон с конфигом по умолчанию',
		() => {
			// hadolint 2.15.1 печатает сообщение одной строкой в кавычках Haskell (`"Error parsing …\n…"`)
			// с путём в копии; пометка — до литерала `\n`, в путях репозитория.
			const { part, runs } = lintRuns({
				Dockerfile: DOCKERFILE,
				'.hadolint.yaml': 'ignored: [DL3025\n',
			});
			expect(part).toStrictEqual({
				unavailable: expect.stringMatching(
					/^"?Error parsing your config file in {2}'\.hadolint\.yaml':$/,
				),
			});
			// Код запуска — 0, сообщение только в stderr: поэтому разбор и смотрит в stderr при коде 0.
			expect(runs.map((r) => ({ argv: r.argv, code: r.code }))).toStrictEqual([
				{ argv: ['ls-files', '-z'], code: 0 },
				{ argv: ['--version'], code: 0 },
				{ argv: ['-f', 'json', '--no-fail', '--', 'Dockerfile'], code: 0 },
			]);
			expect(runs.at(-1)?.err).toMatch(/^"?Error parsing your config file in /);
		},
		TIMEOUT,
	);

	test(
		'HADOLINT_IGNORE и HADOLINT_FORMAT=tty в окружении прогона не действуют',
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
		'конфиг в HOME и XDG_CONFIG_HOME окружения прогона не действует',
		() => {
			// Оба места, где hadolint ищет конфиг пользователя, гасят DL3025; запуск их не видит.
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
		'имена с дефисом в начале и с пробелом разбираются как пути',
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
