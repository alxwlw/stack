import { relative } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import {
	bareVersion,
	failureReason,
	type FollowPart,
	type GuardrailRun,
	type GuardrailToolModule,
} from './guardrails-tool.ts';
import { launchEnvironment, walkGuardrails } from './guardrails-walk.ts';
import { fakeGuardrailRunner, repoDir, withTmpRoot } from './testkit.ts';
import {
	cleanMade,
	fakeTool,
	keyOf,
	made,
	names,
	OK,
	ok,
	parts,
	type Setup,
	walk,
} from './testkit-walk.ts';

afterAll(cleanMade);

describe('walkGuardrails: общее', () => {
	test('git ls-files не удался — весь исход недоступен, один вызов', () => {
		walk(
			{
				files: { 'a.alpha': 'x' },
				tools: [fakeTool('alpha')],
				rows: { 'git ls-files -z': { code: 128, out: '', err: 'fatal: not a repository\n' } },
			},
			({ out, calls }) => {
				expect(out).toStrictEqual({ unavailable: 'fatal: not a repository' });
				expect(calls.map(keyOf)).toStrictEqual(['git ls-files -z']);
			},
		);
	});

	test('файлов нет — все части и шаги skipped (no files), вызов один', () => {
		const follow = { label: 'step', run: () => ({ skipped: 'ran' }) };
		walk(
			{
				files: {},
				tools: [fakeTool('alpha'), fakeTool('beta', { follow })],
				pins: ['alpha', 'beta'],
			},
			({ out, calls }) => {
				expect(out).toStrictEqual({
					tools: [
						{ name: 'alpha', part: { skipped: 'no files' } },
						{ name: 'beta', part: { skipped: 'no files' } },
					],
					steps: [{ label: 'step', part: { skipped: 'no files' } }],
				});
				expect(calls.map(keyOf)).toStrictEqual(['git ls-files -z']);
			},
		);
	});

	test('набор пуст — бинарник не ищется', () => {
		walk(
			{
				files: { 'a.alpha': 'x' },
				tools: [fakeTool('alpha'), fakeTool('beta')],
				pins: ['alpha', 'beta'],
				rows: { '/bin/alpha a.alpha': OK() },
			},
			({ out, calls }) => {
				expect(parts(out).tools).toStrictEqual([
					ok('alpha', 1),
					{ name: 'beta', part: { skipped: 'no files' } },
				]);
				expect(calls.map(keyOf)).toStrictEqual([
					'git ls-files -z',
					'proto bin alpha',
					'/bin/alpha --version',
					'/bin/alpha a.alpha',
				]);
			},
		);
	});

	test('относительный корень приводится к абсолютному', () => {
		let seen = '';
		const follow = {
			label: 'step',
			run: ({ root }: { root: string }): FollowPart<string> => {
				seen = root;
				return { skipped: 'seen' };
			},
		};
		const dir = repoDir({ 'a.alpha': 'x' });
		made.push(dir);
		const fake = fakeGuardrailRunner({
			'git ls-files -z': OK('a.alpha\0'),
			'proto bin alpha': OK('/bin/alpha\n'),
			'/bin/alpha --version': OK('1.2.3\n'),
			'/bin/alpha a.alpha': OK(),
		});
		withTmpRoot((tmp) => {
			walkGuardrails([fakeTool('alpha', { follow })], {
				repoRoot: relative(process.cwd(), dir),
				prototools: names('alpha'),
				port: { run: fake.run, env: { TMPDIR: tmp } },
				prBase: { base: 'origin/main' },
			});
		});
		expect(seen).toBe(dir);
	});
});

describe('walkGuardrails: поиск бинарников и спутник', () => {
	const alpha = (seen: (string | undefined)[] = []): GuardrailToolModule<string> =>
		fakeTool('alpha', {
			companion: 'beta',
			argv: ({ set, companion }) => {
				seen.push(companion);
				return [`--with=${companion ?? 'none'}`, ...set];
			},
		});

	test('каждый бинарник ищется один раз', () => {
		walk(
			{
				files: { 'a.alpha': 'x', 'b.beta': 'y' },
				tools: [alpha(), fakeTool('beta')],
				rows: { '/bin/alpha --with=/bin/beta a.alpha': OK(), '/bin/beta b.beta': OK() },
			},
			({ out, calls }) => {
				expect(parts(out).tools).toStrictEqual([ok('alpha', 1), ok('beta', 1)]);
				expect(calls.map(keyOf)).toStrictEqual([
					'git ls-files -z',
					'proto bin alpha',
					'/bin/alpha --version',
					'proto bin beta',
					'/bin/beta --version',
					'/bin/alpha --with=/bin/beta a.alpha',
					'/bin/beta b.beta',
				]);
			},
		);
	});

	test('спутник недоступен — часть beta unavailable даже при пустом своём наборе', () => {
		const seen: (string | undefined)[] = [];
		walk(
			{
				files: { 'a.alpha': 'x' },
				tools: [alpha(seen), fakeTool('beta')],
				pins: ['alpha'],
				rows: { '/bin/alpha --with=none a.alpha': OK() },
			},
			({ out }) => {
				expect(parts(out).tools).toStrictEqual([
					ok('alpha', 1),
					{ name: 'beta', part: { unavailable: '.prototools has no beta pin' } },
				]);
				expect(seen).toStrictEqual([undefined]);
			},
		);
	});

	test('спутник нужен только зависимому — свой набор пуст, запуска нет', () => {
		walk(
			{
				files: { 'a.alpha': 'x' },
				tools: [alpha(), fakeTool('beta')],
				rows: { '/bin/alpha --with=/bin/beta a.alpha': OK() },
			},
			({ out, calls }) => {
				expect(parts(out).tools).toStrictEqual([
					ok('alpha', 1),
					{ name: 'beta', part: { skipped: 'no files' } },
				]);
				expect(calls.map(keyOf).filter((k) => k.startsWith('/bin/beta'))).toStrictEqual([
					'/bin/beta --version',
				]);
			},
		);
	});

	test('спутника нет в списке — Error до первого вызова порта', () => {
		const fake = fakeGuardrailRunner({});
		expect(() =>
			walkGuardrails([fakeTool('alpha', { companion: 'ghost' })], {
				repoRoot: '/nonexistent',
				prototools: names('alpha'),
				port: { run: fake.run, env: {} },
				prBase: { base: 'origin/main' },
			}),
		).toThrow(/ghost/);
		expect(fake.calls).toStrictEqual([]);
	});

	test('условие не выполнено — бинарник не ищется', () => {
		walk(
			{
				files: { 'a.alpha': 'x' },
				tools: [fakeTool('alpha', { precondition: () => ({ unavailable: 'no config' }) })],
			},
			({ out, calls }) => {
				expect(parts(out).tools).toStrictEqual([
					{ name: 'alpha', part: { unavailable: 'no config' } },
				]);
				expect(calls.map(keyOf)).toStrictEqual(['git ls-files -z']);
			},
		);
	});

	test('версия: из разбора, иначе reportedVersion, иначе найденная', () => {
		const reported = fakeTool('beta');
		walk(
			{
				files: { 'a.alpha': 'x', 'b.beta': 'y', 'c.gamma': 'z' },
				tools: [
					fakeTool('alpha', { parse: () => ({ version: '9.9.9', violations: [] }) }),
					{
						...reported,
						binary: {
							proto: 'beta',
							versionArgv: ['--version'],
							version: bareVersion,
							reportedVersion: '4.5.6',
						},
					},
					fakeTool('gamma'),
				],
				rows: { '/bin/alpha a.alpha': OK(), '/bin/beta b.beta': OK(), '/bin/gamma c.gamma': OK() },
			},
			({ out }) => {
				expect(
					parts(out).tools.map((t) => [t.name, 'version' in t.part && t.part.version]),
				).toStrictEqual([
					['alpha', '9.9.9'],
					['beta', '4.5.6'],
					['gamma', '1.2.3'],
				]);
			},
		);
	});

	test('раннер: без поиска и пробы', () => {
		const runner = fakeTool('run', {
			binary: { command: () => '/runner/bin' },
			parse: () => ({ version: '7.0.0', violations: [] }),
		});
		walk(
			{
				files: { 'x.run': 'x', 'y.txt': 'y' },
				tools: [runner],
				rows: { '/runner/bin x.run': OK() },
			},
			({ out, calls }) => {
				expect(parts(out).tools).toStrictEqual([
					{ name: 'run', part: { version: '7.0.0', files: 1, violations: [] } },
				]);
				expect(calls.map(keyOf)).toStrictEqual(['git ls-files -z', '/runner/bin x.run']);
			},
		);
	});

	test('раннер, чей разбор не назвал версию — Error', () => {
		const runner = fakeTool('run', { binary: { command: () => '/runner/bin' } });
		expect(() =>
			walk(
				{ files: { 'x.run': 'x' }, tools: [runner], rows: { '/runner/bin x.run': OK() } },
				() => {},
			),
		).toThrow(/reported no version/);
	});
});

describe('walkGuardrails: окружение', () => {
	test('поправки всех записей у каждого запуска; окружение порта не меняется', () => {
		const original = { PATH: '/p', ALPHA_X: '1', KEEP: 'k' };
		const frozen = Object.freeze({ ...original });
		const dir = repoDir({ 'a.alpha': 'x', 'b.beta': 'y' });
		made.push(dir);
		withTmpRoot((tmp) => {
			const env: NodeJS.ProcessEnv = Object.freeze({ ...frozen, TMPDIR: tmp });
			const fake = fakeGuardrailRunner({
				'git ls-files -z': OK('a.alpha\0b.beta\0'),
				'proto bin alpha': OK('/bin/alpha\n'),
				'/bin/alpha --version': OK('1.2.3\n'),
				'proto bin beta': OK('/bin/beta\n'),
				'/bin/beta --version': OK('1.2.3\n'),
				'/bin/alpha a.alpha': OK(),
				'/bin/beta b.beta': OK(),
			});
			walkGuardrails(
				[
					fakeTool('alpha', {
						environment: (e) =>
							Object.fromEntries(Object.entries(e).filter(([k]) => !k.startsWith('ALPHA_'))),
					}),
					fakeTool('beta', { environment: (e) => ({ ...e, BETA_MARK: '1' }) }),
				],
				{
					repoRoot: dir,
					prototools: names('alpha', 'beta'),
					port: { run: fake.run, env },
					prBase: { base: 'origin/main' },
				},
			);
			expect(fake.calls).toHaveLength(7);
			for (const c of fake.calls) {
				expect(c.env, keyOf(c)).toStrictEqual({
					PATH: '/p',
					KEEP: 'k',
					TMPDIR: tmp,
					BETA_MARK: '1',
				});
			}
			expect(env).toStrictEqual({ ...original, TMPDIR: tmp });
		});
	});

	test('launchEnvironment: поправки в порядке списка, вход не меняется', () => {
		const input = Object.freeze({ A: '1' });
		const out = launchEnvironment(
			[
				fakeTool('alpha', { environment: (e) => ({ ...e, B: `${e.A}b` }) }),
				fakeTool('beta', { environment: (e) => ({ ...e, C: `${e.B}c` }) }),
				fakeTool('gamma'),
			],
			input,
		);
		expect(out).toStrictEqual({ A: '1', B: '1b', C: '1bc' });
		expect(input).toStrictEqual({ A: '1' });
	});

	test('<NAME>_BIN — из окружения прогона до поправок', () => {
		walk(
			{
				files: { 'a.alpha': 'x' },
				tools: [
					fakeTool('alpha', {
						environment: (e) =>
							Object.fromEntries(Object.entries(e).filter(([k]) => !k.startsWith('ALPHA_'))),
					}),
				],
				env: { ALPHA_BIN: '/x/alpha' },
				rows: { '/x/alpha --version': OK('1.2.3\n'), '/x/alpha a.alpha': OK() },
			},
			({ out, calls }) => {
				expect(parts(out).tools).toStrictEqual([ok('alpha', 1)]);
				expect(calls.map(keyOf)).toStrictEqual([
					'git ls-files -z',
					'/x/alpha --version',
					'/x/alpha a.alpha',
				]);
				for (const c of calls) expect(c.env.ALPHA_BIN).toBeUndefined();
			},
		);
	});
});

describe('walkGuardrails: шаги', () => {
	test('шаг прочитан: bin найденный, launch в cwd записи, launchAtRoot в корне', () => {
		let input: Parameters<NonNullable<GuardrailToolModule['follow']>['run']>[0] | undefined;
		const follow = {
			label: 'commits',
			run: (i: NonNullable<typeof input>): FollowPart<string> => {
				input = i;
				i.launch('in-copy', ['1']);
				i.launchAtRoot('at-root', ['2']);
				return { heading: 'h', violations: [] };
			},
		};
		walk(
			{
				files: { 'a.alpha': 'x', 'n.txt': 'y' },
				tools: [fakeTool('alpha', { place: 'copy', follow })],
				prBase: { base: 'origin/dev' },
				rows: { '/bin/alpha a.alpha': OK(), 'in-copy 1': OK(), 'at-root 2': OK() },
			},
			({ out, calls, dir, tmp }) => {
				expect(parts(out).steps).toStrictEqual([
					{ label: 'commits', part: { heading: 'h', violations: [] } },
				]);
				expect(input?.bin).toBe('/bin/alpha');
				expect(input?.root).toBe(dir);
				expect(input?.files).toStrictEqual(['a.alpha', 'n.txt']);
				expect(input?.prBase).toStrictEqual({ base: 'origin/dev' });
				const copy = calls.find((c) => c.cmd === 'in-copy')?.cwd;
				expect(copy?.startsWith(tmp)).toBe(true);
				expect(calls.find((c) => c.cmd === 'at-root')?.cwd).toBe(dir);
			},
		);
	});

	test('шаг при пустом наборе — skipped (no files)', () => {
		let called = 0;
		const follow = {
			label: 'step',
			run: (): FollowPart<string> => {
				called += 1;
				return { skipped: 'ran' };
			},
		};
		walk(
			{
				files: { 'b.beta': 'y' },
				tools: [fakeTool('alpha', { follow }), fakeTool('beta')],
				rows: { '/bin/beta b.beta': OK() },
			},
			({ out }) => {
				expect(parts(out).steps).toStrictEqual([{ label: 'step', part: { skipped: 'no files' } }]);
				expect(called).toBe(0);
			},
		);
	});

	const reasons: [string, () => Setup][] = [
		[
			'нет пина',
			() => ({
				files: { 'a.alpha': 'x' },
				tools: [fakeTool('alpha', { follow: stepNever() })],
				pins: [],
			}),
		],
		[
			'разбор отдал unavailable',
			() => ({
				files: { 'a.alpha': 'x' },
				tools: [
					fakeTool('alpha', {
						follow: stepNever(),
						parse: (r) => ({ unavailable: failureReason(r) }),
					}),
				],
				rows: { '/bin/alpha a.alpha': { code: 2, out: '', err: 'broken\n' } },
			}),
		],
		[
			'сбой копии',
			() => ({
				files: { 'a.alpha': 'x' },
				tools: [fakeTool('alpha', { place: 'copy', follow: stepNever() })],
				env: { TMPDIR: '/nonexistent-for-copy' },
			}),
		],
	];

	function stepNever(): NonNullable<GuardrailToolModule['follow']> {
		return {
			label: 'step',
			run: () => {
				throw new Error('follow.run не должен быть вызван');
			},
		};
	}

	test.each(reasons)('шаг при недоступной первой части: %s', (_name, make) => {
		walk(make(), ({ out }) => {
			expect(parts(out).steps).toStrictEqual([
				{ label: 'step', part: { skipped: 'alpha unavailable' } },
			]);
		});
	});

	test('запись нужна только как спутник: её часть и шаг — skipped (no files), шаг не запускается', () => {
		walk(
			{
				files: { 'a.alpha': 'x' },
				tools: [
					fakeTool('alpha', { companion: 'beta' }),
					fakeTool('beta', { follow: stepNever() }),
				],
				rows: { '/bin/alpha a.alpha': OK() },
			},
			({ out }) => {
				expect(parts(out).tools[1]).toStrictEqual({ name: 'beta', part: { skipped: 'no files' } });
				expect(parts(out).steps).toStrictEqual([{ label: 'step', part: { skipped: 'no files' } }]);
			},
		);
	});

	test('шаг при недоступной первой части: сбой HOME', () => {
		const dir = repoDir({ 'a.alpha': 'x', 'b.beta': 'y' });
		made.push(dir);
		withTmpRoot((tmp) => {
			const env: NodeJS.ProcessEnv = { TMPDIR: tmp };
			const fake = fakeGuardrailRunner({
				'git ls-files -z': OK('a.alpha\0b.beta\0'),
				'proto bin alpha': OK('/bin/alpha\n'),
				'/bin/alpha --version': OK('1.2.3\n'),
				'proto bin beta': OK('/bin/beta\n'),
				'/bin/beta --version': OK('1.2.3\n'),
				'/bin/alpha a.alpha': () => {
					env.TMPDIR = '/nonexistent-for-home';
					return OK();
				},
			});
			const out = parts(
				walkGuardrails(
					[
						fakeTool('alpha', { place: 'copy' }),
						fakeTool('beta', { place: 'copy', emptyHome: true, follow: stepNever() }),
					],
					{
						repoRoot: dir,
						prototools: names('alpha', 'beta'),
						port: { run: fake.run, env },
						prBase: { base: 'origin/main' },
					},
				),
			);
			expect(out.steps).toStrictEqual([{ label: 'step', part: { skipped: 'beta unavailable' } }]);
		});
	});

	test('шаги после всех инструментов, в порядке списка', () => {
		const log: string[] = [];
		const step = (n: string) => ({
			label: `step-${n}`,
			run: (): FollowPart<string> => {
				log.push(`step ${n}`);
				return { skipped: n };
			},
		});
		const tool = (n: string, follow?: ReturnType<typeof step>) =>
			fakeTool(n, {
				...(follow === undefined ? {} : { follow }),
				parse: () => {
					log.push(`tool ${n}`);
					return [];
				},
			});
		walk(
			{
				files: { 'a.a': '1', 'b.b': '2', 'c.c': '3' },
				tools: [tool('a', step('a')), tool('b'), tool('c', step('c'))],
				rows: { '/bin/a a.a': OK(), '/bin/b b.b': OK(), '/bin/c c.c': OK() },
			},
			({ out }) => {
				expect(log).toStrictEqual(['tool a', 'tool b', 'tool c', 'step a', 'step c']);
				const o = parts(out);
				expect(o.tools.map((t) => t.name)).toStrictEqual(['a', 'b', 'c']);
				expect(o.steps).toStrictEqual([
					{ label: 'step-a', part: { skipped: 'a' } },
					{ label: 'step-c', part: { skipped: 'c' } },
				]);
			},
		);
	});
});

describe('walkGuardrails: причины в путях репозитория', () => {
	test('разбор и шаг place copy теряют путь копии, place root — не тронут', () => {
		let copyDir = '';
		let stepDir = '';
		const follow = {
			label: 'step',
			run: ({
				launch,
			}: {
				launch: (c: string, a: string[]) => GuardrailRun;
			}): FollowPart<string> => {
				launch('probe', []);
				return { unavailable: `${stepDir}/a.txt in ${stepDir}` };
			},
		};
		walk(
			{
				files: { 'a.alpha': 'x', 'b.beta': 'y', 'c.gamma': 'z' },
				tools: [
					fakeTool('alpha', {
						place: 'copy',
						parse: () => ({ unavailable: `${copyDir}/a.txt in ${copyDir}` }),
					}),
					fakeTool('beta', { place: 'copy', follow }),
					fakeTool('gamma', { parse: () => ({ unavailable: `${copyDir}/a.txt` }) }),
				],
				rows: {
					'/bin/alpha a.alpha': (cwd) => {
						copyDir = cwd ?? '';
						return OK();
					},
					'/bin/beta b.beta': OK(),
					'/bin/gamma c.gamma': OK(),
					probe: (cwd) => {
						stepDir = cwd ?? '';
						return OK();
					},
				},
			},
			({ out }) => {
				const o = parts(out);
				expect(o.tools[0]?.part).toStrictEqual({ unavailable: 'a.txt in .' });
				expect(o.tools[2]?.part).toStrictEqual({ unavailable: `${copyDir}/a.txt` });
				expect(o.steps[0]?.part).toStrictEqual({ unavailable: 'a.txt in .' });
				expect(copyDir.length).toBeGreaterThan(1);
			},
		);
	});
});
