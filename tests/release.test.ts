// Выпуск этого репозитория, только продукт: пакеты engine и repo-rules, publish.yml, action canon-publish и
// docs/release.md. Команды релиза на временных деревьях — в packages/engine/src (release, set-version, author).
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse, parseAllDocuments } from 'yaml';

import {
	DEP_FIELDS,
	publishAll,
	type Publisher,
	releasePackages,
	WAIT_BUDGET,
} from '../packages/engine/src/release.ts';
import { repoDir, ROOT } from '../packages/engine/src/testkit.ts';
import { callsOf, ownWorkflows, WORKFLOWS } from './testkit-calls.ts';

const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

type Manifest = { name: string; version: string } & Record<
	string,
	Record<string, string> | undefined
>;

const manifest = (dir: string): Manifest =>
	JSON.parse(read(`packages/${dir}/package.json`)) as Manifest;
const ENGINE = manifest('engine');
const RULES = manifest('repo-rules');

test('WAIT_BUDGET: бюджет ожидания реестра совпадает с docs/release.md', () => {
	const m = /the job waits \((\d+) attempts, (\d+) s apart\)/.exec(read('docs/release.md'));
	expect(m).not.toBeNull();
	expect(WAIT_BUDGET).toEqual({ attempts: Number(m?.[1]), intervalMs: Number(m?.[2]) * 1000 });
});

// Объявления пакетов этого репозитория в манифесте, по всем полям зависимостей: «<поле> <имя>» и спецификатор.
function ownDeps(of: Manifest): { at: string; spec: string }[] {
	const names = new Set(releasePackages(ROOT).map((p) => p.name));
	return DEP_FIELDS.flatMap((field) =>
		Object.entries(of[field] ?? {})
			.filter(([name]) => names.has(name))
			.map(([name, spec]) => ({ at: `${field} ${name}`, spec })),
	);
}

describe('связность релиза', () => {
	test('все пакеты репозитория на одной версии', () => {
		const versions = releasePackages(ROOT).map((p) => p.version);
		expect(versions).toStrictEqual(versions.map(() => ENGINE.version));
		expect(versions.length).toBeGreaterThanOrEqual(2);
	});

	test('из пакетов репозитория движок объявляет только repo-rules в dependencies, ровно своей версией', () => {
		expect(ENGINE.version).toBe(RULES.version);
		expect(ownDeps(ENGINE)).toStrictEqual([
			{ at: `dependencies ${RULES.name}`, spec: ENGINE.version },
		]);
	});

	test('pnpm-lock: repo-rules у движка взят из workspace, а не из реестра', () => {
		type Lock = { importers: Record<string, { dependencies?: Record<string, unknown> }> };
		// pnpm 12 пишет lockfile из двух документов: окружение (packageManager) и проект; нужен второй.
		const lock = parseAllDocuments(read('pnpm-lock.yaml'))
			.map((d) => d.toJS() as Lock)
			.find((d) => d.importers['packages/engine'] !== undefined);
		expect(lock?.importers['packages/engine']?.dependencies?.[RULES.name]).toStrictEqual({
			specifier: ENGINE.version,
			version: 'link:../repo-rules',
		});
	});

	test('repo-rules не зависит ни от одного пакета репозитория, движка тоже', () => {
		expect(ownDeps(RULES)).toStrictEqual([]);
	});
});

test('пакеты репозитория — engine и repo-rules, engine публикуется первым', () => {
	expect(releasePackages(ROOT).map((p) => p.dir)).toStrictEqual(['engine', 'repo-rules']);
});

// releasePackages идёт по алфавиту каталогов, а не по зависимостям: engine публикуется РАНЬШЕ repo-rules, от
// которого зависит точной версией. Щель: пока repo-rules не опубликован (между двумя публикациями или после падения
// второй), engine этой версии уже лежит в реестре, а поставить его нельзя — нужной версии repo-rules там нет.
// Закрывается она тем, что джоба красная и повтор того же тега пропускает выложенное и довыкладывает остальное; пакет
// канона называет движок точной версией и переходит на новую своим выпуском. Сам порядок публикации щель не убирает.
describe('порядок публикации', () => {
	const product = () => releasePackages(ROOT);

	test('падение между ними: движок уже в реестре, повтор тега довыкладывает repo-rules', async () => {
		const present = new Set<string>();
		let failing = true;
		const registry: Publisher = {
			has: (name) => Promise.resolve(present.has(name)),
			served: () => Promise.resolve('served'),
			publish(pkg) {
				if (failing && pkg.dir === 'repo-rules') return Promise.reject(new Error('npm failed'));
				present.add(pkg.name);
				return Promise.resolve();
			},
		};
		await expect(publishAll(product(), registry)).rejects.toThrow('npm failed');
		expect([...present]).toStrictEqual([ENGINE.name]);
		failing = false;
		expect(await publishAll(product(), registry)).toStrictEqual({
			published: [RULES.name],
			skipped: [ENGINE.name],
		});
	});
});

describe('publish.yml и action canon-publish', () => {
	const action = read('.github/actions/canon-publish/action.yml');
	const publish = read('.github/workflows/publish.yml');
	const lines = (line: string): number =>
		action.split('\n').filter((l) => l.trim() === line).length;

	test('publish.yml публикует через canon-publish.yml', () => {
		expect(publish).toContain('uses: ./.github/workflows/canon-publish.yml');
	});

	test('публикует одна строка action — stack-engine publish', () => {
		expect(lines('run: bun "$ENGINE" publish')).toBe(1);
	});

	test('тег проверяется в action через stack-engine check-tag', () => {
		expect(lines('run: bun "$ENGINE" check-tag "$GITHUB_REF_NAME"')).toBe(1);
	});

	test('ни action, ни publish.yml не перечисляют пакеты и не спрашивают реестр сами', () => {
		for (const text of [publish, action]) {
			expect(text).not.toContain('for p in');
			expect(text).not.toContain('npm view');
			expect(text).not.toContain('"$NPM" view');
		}
	});
});

// Job рассылки идёт без node_modules (docs/release.md, «Why the rollout job skips install»).
test('rollout.ts тянет только node:* и release.ts движка', () => {
	const imports = new Bun.Transpiler({ loader: 'ts' })
		.scanImports(read('packages/engine/src/rollout.ts'))
		.map((i) => i.path)
		.filter((p) => !p.startsWith('node:'));
	expect(imports).toStrictEqual(['./release.ts']);
});

// Канона здесь нет, значит выпуск этого репозитория никого не рассылает.
describe('выпуск никого не рассылает', () => {
	const own = [...ownWorkflows()];

	test('ни один свой workflow не запускается по workflow_run', () => {
		expect(own.map(([path]) => path)).toContain(`${WORKFLOWS}publish.yml`);
		const after = own.filter(([, text]) => {
			const { on } = parse(text) as { on?: unknown };
			if (typeof on === 'string') return on === 'workflow_run';
			if (Array.isArray(on)) return on.includes('workflow_run');
			return typeof on === 'object' && on !== null && Object.hasOwn(on, 'workflow_run');
		});
		expect(after.map(([path]) => path)).toStrictEqual([]);
	});

	test('ни один свой workflow не зовёт canon-rollout.yml', () => {
		const calls = own.flatMap(([path, text]) => callsOf(path, text));
		expect(calls.map((c) => c.target)).toContain(`${WORKFLOWS}canon-publish.yml`);
		expect(
			calls.filter((c) => c.target === `${WORKFLOWS}canon-rollout.yml`).map((c) => c.from),
		).toStrictEqual([]);
	});

	test('stack-engine rollout в корне репозитория отказывает до первого запроса: пакета канона нет', () => {
		// Подменённый fetch оставляет след: рассылка, дошедшая до запроса, видна и без сети.
		const dir = repoDir({
			'fetch.ts': `import { writeFileSync } from 'node:fs';
globalThis.fetch = (async (input: string | URL | Request) => {
	writeFileSync(process.env['REQUESTED'] ?? '', String(input));
	return new Response('[]', { status: 200 });
}) as typeof fetch;
`,
		});
		const requested = join(dir, 'requested');
		const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
		const bin = join(ROOT, 'packages', 'engine', 'src', 'author-bin.mjs');
		const res = Bun.spawnSync(
			[process.execPath, '--preload', join(dir, 'fetch.ts'), bin, 'rollout'],
			{
				cwd: ROOT,
				env: {
					PATH: process.env.PATH ?? '',
					REQUESTED: requested,
					VERSION: 'v1.2.3',
					STACK_BOT_APP_ID: '42',
					STACK_BOT_PRIVATE_KEY: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
				},
				stdout: 'pipe',
				stderr: 'pipe',
			},
		);
		expect(res.stderr.toString()).toContain(
			'no canon package: packages/*/canon/settings.json not found',
		);
		expect(res.exitCode).toBe(1);
		expect(res.stdout.toString()).toBe('');
		expect(existsSync(requested)).toBe(false);
	});
});
