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

describe('walkGuardrails: general', () => {
	test('git ls-files failed: the whole outcome is unavailable, one call', () => {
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

	test('no files: all parts and steps are skipped (no files), one call', () => {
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

	test('an empty set: the binary is not looked up', () => {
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

	test('a relative root is resolved to an absolute one', () => {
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

describe('walkGuardrails: binary lookup and companion', () => {
	const alpha = (seen: (string | undefined)[] = []): GuardrailToolModule<string> =>
		fakeTool('alpha', {
			companion: 'beta',
			argv: ({ set, companion }) => {
				seen.push(companion);
				return [`--with=${companion ?? 'none'}`, ...set];
			},
		});

	test('every binary is looked up once', () => {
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

	test('companion unavailable: part beta is unavailable even with its own set empty', () => {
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

	test('the companion is needed only by its dependant: own set empty, no launch', () => {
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

	test('a companion missing from the list is an Error before the first port call', () => {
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

	test('condition not met: the binary is not looked up', () => {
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

	test('version: from the parse, else reportedVersion, else the found one', () => {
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

	test('runner: no lookup and no probe', () => {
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

	test('a runner whose parse named no version is an Error', () => {
		const runner = fakeTool('run', { binary: { command: () => '/runner/bin' } });
		expect(() =>
			walk(
				{ files: { 'x.run': 'x' }, tools: [runner], rows: { '/runner/bin x.run': OK() } },
				() => {},
			),
		).toThrow(/reported no version/);
	});
});

describe('walkGuardrails: environment', () => {
	test('the adjustments of all entries apply to every launch; the port environment does not change', () => {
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

	test('launchEnvironment: adjustments in list order, the input does not change', () => {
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

	test('<NAME>_BIN comes from the run environment before adjustments', () => {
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

describe('walkGuardrails: steps', () => {
	test('a step is read: bin is the found one, launch in the entry cwd, launchAtRoot in the root', () => {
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

	test('a step on an empty set is skipped (no files)', () => {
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
			'no pin',
			() => ({
				files: { 'a.alpha': 'x' },
				tools: [fakeTool('alpha', { follow: stepNever() })],
				pins: [],
			}),
		],
		[
			'the parse returned unavailable',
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
			'copy failure',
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
				throw new Error('follow.run must not be called');
			},
		};
	}

	test.each(reasons)('step when the first part is unavailable: %s', (_name, make) => {
		walk(make(), ({ out }) => {
			expect(parts(out).steps).toStrictEqual([
				{ label: 'step', part: { skipped: 'alpha unavailable' } },
			]);
		});
	});

	test('an entry needed only as a companion: its part and step are skipped (no files), the step does not run', () => {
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

	test('step when the first part is unavailable: HOME failure', () => {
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

	test('steps come after all tools, in list order', () => {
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

describe('walkGuardrails: reasons in repository paths', () => {
	test('parse and step of place copy lose the copy path, place root is untouched', () => {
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
