import {
	appendFileSync,
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { syncRepo } from '@alxwlw/stack-engine/internal/check.ts';
import { readStackConfig } from '@alxwlw/stack-engine/internal/config.ts';
import { initConfig } from '@alxwlw/stack-engine/internal/init.ts';
import { MOON_WORKSPACE } from '@alxwlw/stack-engine/internal/repo.ts';
import {
	git,
	isolateGitConfig,
	protoBin,
	ROOT,
	runTool,
} from '@alxwlw/stack-engine/internal/testkit.ts';
import { afterAll, beforeAll, expect, test } from 'bun:test';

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
	// Файлы образца потом форматирует oxfmt по конфигу канона (задача format красная иначе).
	put(
		'app/tsconfig.json',
		'{ "compilerOptions": { "strict": true, "noEmit": true, "types": [] }, "include": ["src"] }\n',
	);
	put('app/src/index.ts', 'export const ok: number = 1;\n');
	put('.gitignore', 'node_modules\n.moon/cache\ndist\n');
	// Входы остальных трёх задач: lock и тест (.prototools приходит из синхронизации канона).
	put('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
	put(
		'app/tests/ok.test.ts',
		'import { expect, test } from "bun:test";\n\ntest("ok", () => {\n  expect(1).toBe(1);\n});\n',
	);
	// Корневой node_modules образца — ссылки на все пакеты и .bin этого репозитория (typescript, oxlint, oxfmt).
	mkdirSync(join(dir, 'node_modules'), { recursive: true });
	for (const name of readdirSync(join(ROOT, 'node_modules')))
		symlinkSync(join(ROOT, 'node_modules', name), join(dir, 'node_modules', name));
	put('app/node_modules/.bin/tsc', '#!/bin/sh\necho decoy\nexit 0\n');
	chmodSync(join(dir, 'app/node_modules/.bin/tsc'), 0o755);
	git(dir, 'init', '-b', 'main');
	initConfig(dir, OWNER_SOURCE, { profile: 'node', with: ['moon-tasks'] });
	const cfg = readStackConfig(dir, OWNER_SOURCE.settings);
	syncRepo(dir, loadCanon(cfg), cfg.exceptions);
	// Канонический .oxlintrc.json расширяет пресеты @alxwlw/oxlint-config, которых в образце нет.
	put('.oxlintrc.json', '{ "options": { "typeAware": true } }\n');
	const fmt = runTool(join(ROOT, 'node_modules/.bin/oxfmt'), ['.'], dir, moonEnv());
	if (fmt.status !== 0) throw new Error(fmt.ctx);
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

// Текст предупреждения moon 2.6.5 о перечисленном входе, которого нет.
const MISSING_INPUT = 'Attempted to hash input';
const TASK_NAMES = ['test', 'lint', 'format', 'typecheck'] as const;
const runAll = (dir: string) =>
	runTool(protoBin('moon'), ['run', ...TASK_NAMES.map((n) => `app:${n}`)], dir, moonEnv());
const hashesOf = (dir: string): Record<string, string> =>
	Object.fromEntries(
		TASK_NAMES.map((name) => [
			name,
			(
				JSON.parse(
					readFileSync(join(dir, `.moon/cache/states/app/${name}/lastRun.json`), 'utf8'),
				) as { hash: string }
			).hash,
		]),
	);

test('moon-tasks: правка lock-файла и .prototools меняет хеш test, lint, format и typecheck, правка вне проекта — нет', () => {
	const tmp = mkdtempSync(join(tmpdir(), 'stack-inputs-'));
	try {
		const dir = join(tmp, 'repo');
		mkdirSync(dir, { recursive: true });
		sample(dir);
		const step = (): Record<string, string> => {
			const run = runAll(dir);
			expect(run.status, run.ctx).toBe(0);
			// Вход, которого нет, moon помечает WARN на каждой задаче; необязательные файлы — фигурные глобы.
			expect(run.stdout + run.stderr, run.ctx).not.toContain(MISSING_INPUT);
			return hashesOf(dir);
		};
		const edit = (path: string, text: string): void => {
			mkdirSync(join(dir, path, '..'), { recursive: true });
			appendFileSync(join(dir, path), text);
			git(dir, 'add', '-A');
			git(dir, 'commit', '-m', path);
		};

		const base = step();
		for (const name of TASK_NAMES) expect(base[name], name).toMatch(/^[0-9a-f]{64}$/u);

		// Контроль: файл за пределами проекта хеш не трогает, иначе «хеш изменился» ничего не доказывает.
		edit('other/x.txt', 'x\n');
		expect(step()).toEqual(base);

		edit('pnpm-lock.yaml', '# changed\n');
		const afterLock = step();
		for (const name of TASK_NAMES) expect(afterLock[name], `lock → ${name}`).not.toBe(base[name]);

		edit('.prototools', '# changed\n');
		const afterPins = step();
		for (const name of TASK_NAMES)
			expect(afterPins[name], `.prototools → ${name}`).not.toBe(afterLock[name]);

		// Правка исходника проекта меняет все четыре хеша (отрицательный вход вроде '!src/**/*' это сломает).
		edit('app/src/index.ts', 'export const two: number = 2;\n');
		const afterSrc = step();
		for (const name of TASK_NAMES)
			expect(afterSrc[name], `src → ${name}`).not.toBe(afterPins[name]);

		// Необязательные файлы проекта, когда они появились, попадают в хеш через фигурные глобы.
		edit('app/bunfig.toml', '# bun\n');
		const afterBunfig = step();
		for (const name of ['test', 'lint', 'typecheck'] as const)
			expect(afterBunfig[name], `bunfig → ${name}`).not.toBe(afterSrc[name]);
		edit('app/package.json', '{}\n');
		const afterManifest = step();
		for (const name of ['test', 'lint', 'typecheck'] as const)
			expect(afterManifest[name], `package.json → ${name}`).not.toBe(afterBunfig[name]);

		// .gitignore читают и oxfmt (корневой, из каталога проекта), и oxlint (проектный).
		edit('.gitignore', 'tmp-ignored\n');
		const afterRootIgnore = step();
		expect(afterRootIgnore.format, 'root .gitignore → format').not.toBe(afterManifest.format);
		edit('app/.gitignore', 'out\n');
		const afterIgnore = step();
		expect(afterIgnore.lint, 'app/.gitignore → lint').not.toBe(afterRootIgnore.lint);
		expect(afterIgnore.format, 'app/.gitignore → format').not.toBe(afterRootIgnore.format);

		// Вложенный конфиг oxlint проекта и корневой читает lint; test и typecheck от них не зависят.
		edit('app/.oxlintrc.json', '{ "rules": {} }\n');
		const afterNested = step();
		expect(afterNested.lint, 'app/.oxlintrc.json → lint').not.toBe(afterIgnore.lint);
		expect(afterNested.test, 'app/.oxlintrc.json → test').toBe(afterIgnore.test);
		expect(afterNested.typecheck, 'app/.oxlintrc.json → typecheck').toBe(afterIgnore.typecheck);
		edit('.oxlintrc.json', '\n');
		const afterRootConfig = step();
		expect(afterRootConfig.lint, 'root .oxlintrc.json → lint').not.toBe(afterNested.lint);

		// Остальные три имени, в каталоге проекта и в корне. Два конфига в одном каталоге oxlint не
		// принимает, поэтому прежний переименовывается.
		let last = afterRootConfig;
		for (const prefix of ['app/', '']) {
			let current = `${prefix}.oxlintrc.json`;
			for (const name of ['.oxlintrc.jsonc', 'oxlint.config.ts', 'oxlint.config.mts']) {
				const next = `${prefix}${name}`;
				git(dir, 'mv', current, next);
				writeFileSync(join(dir, next), name.startsWith('.') ? '{}\n' : 'export default {};\n');
				git(dir, 'add', '-A');
				git(dir, 'commit', '-m', next);
				const renamed = step();
				edit(next, '// правка\n');
				const edited = step();
				expect(edited.lint, `${next} → lint`).not.toBe(renamed.lint);
				expect(renamed.lint, `${current} → ${next}`).not.toBe(last.lint);
				last = edited;
				current = next;
			}
		}

		// git-игнорируемые файлы проекта (dist) в хеш format не входят: их содержимое зависит от прогонов.
		mkdirSync(join(dir, 'app/dist'), { recursive: true });
		writeFileSync(join(dir, 'app/dist/out.js'), 'a\n');
		expect(step()).toEqual(last);
		writeFileSync(join(dir, 'app/dist/out.js'), 'b\n');
		expect(step()).toEqual(last);

		// Контроль текста предупреждения: настоящий пропавший вход его печатает.
		const task = join(dir, '.moon/tasks/oxfmt.yml');
		writeFileSync(task, readFileSync(task, 'utf8').replace("'/pnpm-lock.yaml'", "'/absent.txt'"));
		const warned = runAll(dir);
		expect(warned.stdout + warned.stderr, warned.ctx).toContain(MISSING_INPUT);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}, 240_000);
