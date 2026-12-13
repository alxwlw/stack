import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, expect, test } from 'bun:test';

import { syncRepo } from '../../engine/src/check.ts';
import { readStackConfig } from '../../engine/src/config.ts';
import { initConfig } from '../../engine/src/init.ts';
import { MOON_WORKSPACE } from '../../engine/src/repo.ts';
import { git, isolateGitConfig, protoBin, ROOT, runTool } from '../../engine/src/testkit.ts';
import { loadCanon, OWNER_SOURCE } from './testkit-owner.ts';

let restore: () => void;
beforeAll(() => {
	restore = isolateGitConfig();
});
afterAll(() => {
	restore();
});

// Окружение moon: без MOON_* и CI. Унаследованный MOON_WORKSPACE_ROOT заставил бы moon отказаться
// («Unable to determine workspace root»), а унаследованный MOON_REMOTE_HOST записал бы артефакты
// теста в общий кэш.
const moonEnv = (): NodeJS.ProcessEnv =>
	Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CI|MOON_\w+)$/u.test(k)));

const TASKS = '.moon/tasks/typescript.yml';
const CANON_PATH = '"$MOON_WORKSPACE_ROOT/node_modules/typescript/bin/tsc"';
const TOKEN_PATH = '$workspaceRoot/node_modules/typescript/bin/tsc';

// Образец: один проект app в воркспейсе moon, корневой typescript — символическая ссылка на
// typescript этого репозитория, в app/node_modules/.bin лежит подставной tsc.
function sample(dir: string): void {
	const put = (path: string, content: string): void => {
		mkdirSync(join(dir, path, '..'), { recursive: true });
		writeFileSync(join(dir, path), content);
	};
	put('package.json', JSON.stringify({ name: 'repo', private: true }));
	put(MOON_WORKSPACE, "projects:\n  app: 'app'\nvcs:\n  defaultBranch: main\n");
	put('tsconfig.options.json', '{}');
	put(
		'app/tsconfig.json',
		JSON.stringify({
			compilerOptions: { strict: true, noEmit: true, types: [] },
			include: ['src'],
		}),
	);
	put('app/src/index.ts', 'export const ok: number = 1;\n');
	put('.gitignore', 'node_modules\n.moon/cache\n');
	mkdirSync(join(dir, 'node_modules'), { recursive: true });
	symlinkSync(join(ROOT, 'node_modules', 'typescript'), join(dir, 'node_modules', 'typescript'));
	put('app/node_modules/.bin/tsc', '#!/bin/sh\necho decoy\nexit 0\n');
	chmodSync(join(dir, 'app/node_modules/.bin/tsc'), 0o755);
	git(dir, 'init', '-b', 'main');
	initConfig(dir, OWNER_SOURCE, { profile: 'node', with: ['moon-tasks'] });
	const cfg = readStackConfig(dir, OWNER_SOURCE.settings);
	syncRepo(dir, loadCanon(cfg), cfg.exceptions);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-m', 'sync');
}

const typecheck = (dir: string) =>
	runTool(protoBin('moon'), ['run', 'app:typecheck'], dir, moonEnv());
const hashOf = (dir: string): string =>
	(
		JSON.parse(
			readFileSync(join(dir, '.moon/cache/states/app/typecheck/lastRun.json'), 'utf8'),
		) as { hash: string }
	).hash;

test('moon-tasks typecheck: хеш одинаков в каталогах разной длины и с пробелом, tsc корневой, ошибка типов красная', () => {
	const tmp = mkdtempSync(join(tmpdir(), 'stack-typecheck-'));
	try {
		const a = join(tmp, 'a', 'repo');
		const b = join(tmp, 'b b b b', 'repo');
		for (const dir of [a, b]) {
			mkdirSync(dir, { recursive: true });
			sample(dir);
		}

		const runs = [a, b].map((dir) => ({ dir, run: typecheck(dir) }));
		for (const { run } of runs) expect(run.status, run.ctx).toBe(0);
		const [ha, hb] = [hashOf(a), hashOf(b)];
		expect(ha).not.toBe('');
		expect(hb).not.toBe('');
		expect(ha).toBe(hb);
		const syncSha = git(b, 'rev-parse', 'HEAD').trim();

		// Контроль: со своим токеном пути хеши разных каталогов различаются, иначе равенство выше
		// ничего не доказывает.
		for (const dir of [a, b]) {
			const file = join(dir, TASKS);
			const text = readFileSync(file, 'utf8');
			expect(text).toContain(CANON_PATH);
			writeFileSync(file, text.replace(CANON_PATH, TOKEN_PATH));
			git(dir, 'commit', '-am', 'токен');
			const run = typecheck(dir);
			expect(run.status, run.ctx).toBe(0);
		}
		expect(hashOf(a)).not.toBe(hashOf(b));

		// Ошибка типов: канон из коммита синхронизации, корневой компилятор, не подставной.
		git(b, 'checkout', syncSha, '--', TASKS);
		writeFileSync(join(b, 'app/src/index.ts'), "export const bad: number = 'a';\n");
		const bad = typecheck(b);
		expect(bad.status, bad.ctx).not.toBe(0);
		expect(bad.stdout + bad.stderr, bad.ctx).toContain('TS2322');
		expect(bad.stdout + bad.stderr, bad.ctx).not.toContain('decoy');
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}, 120_000);
