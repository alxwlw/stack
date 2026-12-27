import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { parsePins } from '@alxwlw/stack-engine/internal/canon.ts';
import {
	git,
	isolateGitConfig,
	put,
	ROOT,
	shallowPrCheckout,
} from '@alxwlw/stack-engine/internal/testkit.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { CLI } from './testkit-owner.ts';
import {
	checkDir,
	finding,
	gitleaksBins,
	GUARD_TIMEOUT as TIMEOUT,
	guardRepos,
	IGNORES,
	leakPrOrigin,
	LINE,
	LOCAL,
	NO_DRIFT,
	noValue,
	PR,
	PUSH,
	violations,
} from './testkit-owner-acceptance.ts';

// Приёмка gitleaks группы guardrails на настоящих пиннутых бинарниках.
describe('check с группой guardrails: gitleaks на настоящих инструментах', () => {
	const PINS = parsePins(readFileSync(join(ROOT, 'packages/stack/canon/files/prototools'), 'utf8'));

	let restore: () => void;
	let tools: Record<string, string>;
	beforeAll(() => {
		restore = isolateGitConfig();
		tools = gitleaksBins();
	});
	// Каталоги фикстур файла: убираются в afterAll, в том числе после упавшего теста.
	const { guardRepo, clean } = guardRepos();
	afterAll(() => {
		restore();
		clean();
	});

	const prOrigin = () => leakPrOrigin(guardRepo);

	test(
		'приёмка 6: закоммиченный секрет — одна находка по файлу, значения в выводе нет',
		() => {
			const { dir } = guardRepo({ 'src/a.ts': LINE });
			const r = checkDir(dir, { env: { ...tools, ...LOCAL } });
			expect(r.code).toBe(1);
			expect(violations(r.err)).toStrictEqual([finding('src/a.ts')]);
			expect(r.err).toContain(`guardrails gitleaks ${PINS.gitleaks}: `);
			expect(r.err).toContain(
				'guardrails gitleaks commits: skipped (no --base outside GitHub Actions)',
			);
			noValue(r);
		},
		TIMEOUT,
	);

	test(
		'приёмка 6 и 8: секрет вне отслеживаемых файлов (.env, игнорируемый, чужой worktree) не виден',
		() => {
			const { dir } = guardRepo({ '.gitignore': IGNORES });
			put(dir, '.env', LINE);
			put(dir, 'x.local', LINE);
			git(dir, 'worktree', 'add', '--detach', '.worktrees/wt');
			put(dir, '.worktrees/wt/untracked.ts', LINE);
			const r = checkDir(dir, { env: { ...tools, ...LOCAL } });
			expect(r.code).toBe(0);
			expect(r.out).toBe(NO_DRIFT);
			noValue(r);
		},
		TIMEOUT,
	);

	test(
		'приёмка 6: без истории тот же мелкий checkout — guardrails-unavailable, не no drift',
		() => {
			const { remote } = prOrigin();
			const work = shallowPrCheckout(remote);
			const r = checkDir(work, { env: { ...tools, ...PR } });
			expect(r.code).toBe(1);
			expect(r.err).toContain(
				'guardrails-unavailable: gitleaks commits — git merge-base origin/main HEAD: ',
			);
			expect(r.out).not.toContain('canon: no drift');
			noValue(r);
		},
		TIMEOUT,
	);

	test(
		'приёмка 6: вне PR (push) — пропуск с пометкой, код 0',
		() => {
			const { dir } = guardRepo({ '.gitignore': IGNORES });
			const r = checkDir(dir, { env: { ...tools, ...PUSH } });
			expect(r.code).toBe(0);
			expect(r.out).toBe(NO_DRIFT);
			expect(r.err).toContain('guardrails gitleaks commits: skipped (not a pull request)');
		},
		TIMEOUT,
	);

	test(
		'--base локально: коммиты ветки от базы сканируются',
		() => {
			const { dir } = guardRepo({ '.gitignore': IGNORES });
			git(dir, 'checkout', '-b', 'feature');
			put(dir, 'leak.ts', LINE);
			git(dir, 'add', 'leak.ts');
			git(dir, 'commit', '-m', 'add leak');
			const added = git(dir, 'rev-parse', 'HEAD').trim();
			git(dir, 'rm', '-q', 'leak.ts');
			git(dir, 'commit', '-m', 'remove leak');
			const r = checkDir(dir, { env: { ...tools, ...LOCAL }, base: 'main' });
			expect(r.code).toBe(1);
			expect(violations(r.err)).toStrictEqual([
				`${finding('leak.ts')} (commit ${added.slice(0, 12)})`,
			]);
			noValue(r);
		},
		TIMEOUT,
	);

	test(
		'--repo относительным путём: скан коммитов идёт от родительского каталога, как с абсолютным',
		async () => {
			const { dir } = guardRepo({ '.gitignore': IGNORES });
			git(dir, 'checkout', '-b', 'feature');
			put(dir, 'a.txt', 'harmless\n');
			git(dir, 'add', 'a.txt');
			git(dir, 'commit', '-m', 'harmless');
			const base = git(dir, 'rev-parse', 'main').trim();
			const proc = Bun.spawn(['bun', CLI, 'check', '--repo', basename(dir), '--base', 'main'], {
				cwd: dirname(dir),
				stdout: 'pipe',
				stderr: 'pipe',
				env: { ...process.env, ...tools, ...LOCAL },
			});
			const [out, err] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
			]);
			expect(err).toContain(`guardrails gitleaks commits ${base.slice(0, 12)}..HEAD: 0 finding(s)`);
			expect(out).toBe(NO_DRIFT);
			expect(await proc.exited).toBe(0);
		},
		TIMEOUT,
	);

	test(
		'сломанный конфиг gitleaks — guardrails-unavailable и canon-not-extended, не no drift',
		() => {
			const { dir } = guardRepo({
				'.gitignore': IGNORES,
				'.gitleaks.toml': '[extend\npath = ".gitleaks.canon.toml"\n',
			});
			const r = checkDir(dir, { env: { ...tools, ...LOCAL } });
			expect(r.code).toBe(1);
			expect(r.err).toContain(
				'guardrails-unavailable: gitleaks — FTL unable to load gitleaks config, err: While parsing config: toml: ',
			);
			expect(r.err).toContain('canon-not-extended');
			expect(r.out).not.toContain('canon: no drift');
		},
		TIMEOUT,
	);

	test(
		'.gitleaks.toml без [extend] — canon-not-extended, gitleaks отработал',
		() => {
			const { dir } = guardRepo({
				'.gitignore': IGNORES,
				'.gitleaks.toml': 'title = "own"\n',
			});
			const r = checkDir(dir, { env: { ...tools, ...LOCAL } });
			expect(r.code).toBe(1);
			expect(r.err).toContain('canon-not-extended');
			expect(r.err).not.toContain('guardrails-unavailable');
		},
		TIMEOUT,
	);

	test(
		'без группы: gitleaks не запускается, секрет не мешает',
		() => {
			const { dir } = guardRepo({ 'src/a.ts': LINE }, { group: false });
			const r = checkDir(dir, { env: { GITLEAKS_BIN: '/nonexistent/gitleaks', ...LOCAL } });
			expect(r.code).toBe(0);
			expect(r.out).toBe(NO_DRIFT);
			expect(r.err).not.toContain('guardrails');
		},
		TIMEOUT,
	);
});
