import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import type { FollowPart, GuardrailRun } from './guardrails-tool.ts';
import { copyTracked, walkGuardrails } from './guardrails-walk.ts';
import { fakeGuardrailRunner, repoDir, withTmpRoot } from './testkit.ts';
import { cleanMade, fakeTool, keyOf, made, names, OK, ok, parts, walk } from './testkit-walk.ts';

afterAll(cleanMade);

describe('walkGuardrails: копия и HOME', () => {
	test('cwd запуска: root — не задан, copy — под корнем временных каталогов', () => {
		const cwds: Record<string, string | undefined> = { alpha: 'unset', beta: 'unset' };
		walk(
			{
				files: { 'a.alpha': 'x', 'b.beta': 'y' },
				tools: [fakeTool('alpha'), fakeTool('beta', { place: 'copy' })],
				rows: {
					'/bin/alpha a.alpha': (cwd) => {
						cwds.alpha = cwd;
						return OK();
					},
					'/bin/beta b.beta': (cwd) => {
						cwds.beta = cwd;
						return OK();
					},
				},
			},
			({ tmp }) => {
				expect(cwds.alpha).toBeUndefined();
				expect(cwds.beta?.startsWith(`${tmp}/stack-gitleaks-`)).toBe(true);
				expect(readdirSync(tmp)).toStrictEqual([]);
			},
		);
	});

	test('одна копия на прогон: записи place copy запускаются в одном каталоге', () => {
		const cwds: (string | undefined)[] = [];
		const row = (cwd: string | undefined) => {
			cwds.push(cwd);
			return OK();
		};
		walk(
			{
				files: { 'a.alpha': 'x', 'b.beta': 'y' },
				tools: [fakeTool('alpha', { place: 'copy' }), fakeTool('beta', { place: 'copy' })],
				rows: { '/bin/alpha a.alpha': row, '/bin/beta b.beta': row },
			},
			({ tmp }) => {
				expect(cwds).toHaveLength(2);
				expect(cwds[0]?.startsWith(`${tmp}/stack-gitleaks-`)).toBe(true);
				expect(cwds[1]).toBe(cwds[0]);
				expect(readdirSync(tmp)).toStrictEqual([]);
			},
		);
	});

	test('cwd шага: у записи root launch без cwd, рядом с копией', () => {
		let seen: string | undefined = 'unset';
		const follow = {
			label: 'step',
			run: ({
				launch,
			}: {
				launch: (c: string, a: string[]) => GuardrailRun;
			}): FollowPart<string> => {
				launch('probe', []);
				return { skipped: 'done' };
			},
		};
		walk(
			{
				files: { 'a.alpha': 'x', 'b.beta': 'y' },
				tools: [fakeTool('alpha', { follow }), fakeTool('beta', { place: 'copy' })],
				rows: {
					'/bin/alpha a.alpha': OK(),
					'/bin/beta b.beta': OK(),
					probe: (cwd) => {
						seen = cwd;
						return OK();
					},
				},
			},
			({ out }) => {
				expect(parts(out).steps).toStrictEqual([{ label: 'step', part: { skipped: 'done' } }]);
				expect(seen).toBeUndefined();
			},
		);
	});

	test('копия только когда нужна: place copy — cwd под корнем, с файлами, после прогона удалена', () => {
		let state: { cwd: string | undefined; content: string } | undefined;
		walk(
			{
				files: { 'a.alpha': 'x', 'd/b.txt': 'inner' },
				tools: [fakeTool('alpha', { place: 'copy' })],
				rows: {
					'/bin/alpha a.alpha': (cwd) => {
						state = { cwd, content: readFileSync(join(cwd ?? '/', 'd/b.txt'), 'utf8') };
						return OK();
					},
				},
			},
			({ tmp }) => {
				expect(state?.cwd?.startsWith(`${tmp}/stack-gitleaks-`)).toBe(true);
				expect(state?.content).toBe('inner');
				expect(readdirSync(tmp)).toStrictEqual([]);
			},
		);
	});

	test('спутник без своих файлов копию не создаёт', () => {
		let during: string[] | undefined;
		walk(
			{
				files: { 'a.alpha': 'x' },
				tools: [fakeTool('alpha', { companion: 'beta' }), fakeTool('beta', { place: 'copy' })],
				rows: {
					'/bin/alpha a.alpha': (_cwd, env) => {
						during = readdirSync(env.TMPDIR ?? '/nonexistent');
						return OK();
					},
				},
			},
			({ out }) => {
				expect(parts(out).tools[1]?.part).toStrictEqual({ skipped: 'no files' });
				expect(during).toStrictEqual([]);
			},
		);
	});

	test('корень временных каталогов — из окружения порта, а не из окружения запуска', () => {
		const corrected = fakeTool('alpha', {
			place: 'copy',
			emptyHome: true,
			environment: (e) => ({ ...e, TMPDIR: '/nonexistent-corrected' }),
		});
		walk(
			{ files: { 'a.alpha': 'x' }, tools: [corrected], rows: { '/bin/alpha a.alpha': OK() } },
			({ out }) => {
				expect(parts(out).tools).toStrictEqual([ok('alpha', 1)]);
			},
		);
	});

	test('запись place copy без готового бинарника не создаёт копию', () => {
		let during: string[] | undefined;
		walk(
			{
				files: { 'a.alpha': 'x', 'c.gamma': 'z' },
				tools: [fakeTool('alpha', { place: 'copy' }), fakeTool('gamma')],
				pins: ['gamma'],
				rows: {
					'/bin/gamma c.gamma': (_cwd, env) => {
						during = readdirSync(env.TMPDIR ?? '/nonexistent');
						return OK();
					},
				},
			},
			({ out }) => {
				expect(parts(out).tools).toStrictEqual([
					{ name: 'alpha', part: { unavailable: '.prototools has no alpha pin' } },
					ok('gamma', 1),
				]);
				expect(during).toStrictEqual([]);
			},
		);
	});

	test('сбой копии — недоступность у каждой записи с place copy, root запущена', () => {
		walk(
			{
				files: { 'a.alpha': 'x', 'b.beta': 'y', 'c.gamma': 'z' },
				tools: [
					fakeTool('alpha', { place: 'copy' }),
					fakeTool('beta', { place: 'copy' }),
					fakeTool('gamma'),
				],
				rows: { '/bin/gamma c.gamma': OK() },
				env: { TMPDIR: '/nonexistent-for-copy' },
			},
			({ out, calls }) => {
				const t = parts(out).tools;
				const first = t[0]?.part;
				expect(
					first && 'unavailable' in first && first.unavailable.startsWith('copy: ENOENT'),
				).toBe(true);
				expect(t[1]?.part).toStrictEqual(first);
				expect(t[2]).toStrictEqual(ok('gamma', 1));
				expect(calls.filter((c) => c.cwd !== undefined)).toStrictEqual([]);
			},
		);
	});

	test('сбой HOME — недоступность; предыдущая запись в копии прочитана', () => {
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
						fakeTool('beta', { place: 'copy', emptyHome: true }),
					],
					{
						repoRoot: dir,
						prototools: names('alpha', 'beta'),
						port: { run: fake.run, env },
						prBase: { base: 'origin/main' },
					},
				),
			);
			expect(out.tools[0]).toStrictEqual(ok('alpha', 1));
			const second = out.tools[1]?.part;
			expect(
				second && 'unavailable' in second && second.unavailable.startsWith('home: ENOENT'),
			).toBe(true);
			expect(fake.calls.map(keyOf)).not.toContain('/bin/beta b.beta');
		});
	});

	test('HOME: новый пустой каталог под корнем, удалён после запуска; у соседей HOME из порта', () => {
		let during: { home?: string; xdg?: string; exists: boolean } | undefined;
		walk(
			{
				files: { 'a.alpha': 'x', 'b.beta': 'y' },
				tools: [fakeTool('alpha', { emptyHome: true }), fakeTool('beta')],
				env: { HOME: '/home/port' },
				rows: {
					'/bin/alpha a.alpha': (_cwd, env) => {
						during = {
							home: env.HOME,
							xdg: env.XDG_CONFIG_HOME,
							exists: existsSync(env.HOME ?? '/nonexistent'),
						};
						return OK();
					},
					'/bin/beta b.beta': OK(),
				},
			},
			({ calls, tmp }) => {
				expect(during?.home).toBe(during?.xdg);
				expect(during?.home?.startsWith(join(tmp, 'stack-home-'))).toBe(true);
				expect(during?.exists).toBe(true);
				expect(readdirSync(tmp)).toStrictEqual([]);
				const betaRun = calls.find((c) => keyOf(c) === '/bin/beta b.beta');
				expect(betaRun?.env.HOME).toBe('/home/port');
				expect(betaRun?.env.XDG_CONFIG_HOME).toBeUndefined();
			},
		);
	});
});

describe('copyTracked', () => {
	const copied: string[] = [];
	afterAll(() => {
		for (const d of copied) rmSync(d, { recursive: true, force: true });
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

	test('ровно перечисленные файлы с содержимым, в новом каталоге под корнем окружения', () => {
		const names = ['a.ts', 'dir/b c.ts', 'файл.ts', '-x.ts', 'deep/er/z.ts'];
		const src = repoDir({ ...Object.fromEntries(names.map((n) => [n, `c:${n}`])), 'skip.ts': 's' });
		copied.push(src);
		withTmpRoot((tmp) => {
			const r = copyTracked(src, names, { TMPDIR: tmp });
			if ('unavailable' in r) throw new Error(r.unavailable);
			copied.push(r.dir);
			expect(r.dir.startsWith(join(tmp, 'stack-gitleaks-'))).toBe(true);
			expect(listAll(r.dir).sort()).toStrictEqual([...names].sort());
			for (const n of names) expect(readFileSync(join(r.dir, n), 'utf8')).toBe(`c:${n}`);
		});
	});

	test('корень окружения недоступен — unavailable, а не исключение', () => {
		const src = repoDir({ 'a.ts': 'a' });
		copied.push(src);
		const r = copyTracked(src, ['a.ts'], { TMPDIR: '/nonexistent' });
		if ('dir' in r) copied.push(r.dir);
		expect('unavailable' in r && r.unavailable.startsWith('copy: ')).toBe(true);
	});

	test('нет файла — unavailable с путём и без нового каталога', () => {
		const src = repoDir({ 'a.ts': 'a' });
		copied.push(src);
		withTmpRoot((tmp) => {
			const before = copies(tmp);
			const r = copyTracked(src, ['a.ts', 'gone.ts'], { TMPDIR: tmp });
			expect('unavailable' in r && r.unavailable.startsWith('copy gone.ts: ')).toBe(true);
			expect(copies(tmp)).toStrictEqual(before);
		});
	});
});
