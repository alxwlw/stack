// Репозиторий, который пишет `stack-engine create`: его workflow зовут наши в рамках договора, проверка и выпуск
// проходят без сети. Движок подложен ссылкой, поэтому `pnpm install` не нужен.
import { spawnSync } from 'node:child_process';
import {
	appendFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';

import { beforeAll, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { AUTHOR_COMMANDS, runAuthor } from '../../engine/src/author.ts';
import { parsePins } from '../../engine/src/canon.ts';
import { COMMANDS } from '../../engine/src/command.ts';
import { createCanon } from '../../engine/src/create.ts';
import { parseNpmrc } from '../../engine/src/npmrc.ts';
import { npmRegistry, publishTargets, releasePackages } from '../../engine/src/release.ts';
import { githubApi } from '../../engine/src/rollout.ts';
import { fakeBin, protoBin, ROOT, runTool, testEnv } from '../../engine/src/testkit.ts';
import { checkWorkflowHygiene } from '../../engine/src/workflow-hygiene.ts';
import {
	callProblems,
	callsOf,
	contractOf,
	excess,
	permissionRequests,
	type Perms,
	WORKFLOWS,
} from './testkit-owner-calls.ts';
import { runStep, type WorkflowStep } from './testkit-owner-step.ts';

const ENGINE_DIR = join(ROOT, 'packages', 'engine');
const ENGINE = JSON.parse(readFileSync(join(ENGINE_DIR, 'package.json'), 'utf8')) as {
	name: string;
	version: string;
};
const CANON_FILES = 'packages/canon/canon/files/';
const PUBLISH = {
	public: '.github/workflows/canon-publish.yml',
	closed: '.github/workflows/canon-publish-registry.yml',
};

/** Команда автора в репозитории канона, в этом же процессе. */
async function author(cwd: string, ...argv: string[]) {
	const lines: string[] = [];
	const code = await runAuthor(
		{ argv, env: {}, cwd, engine: ENGINE },
		{ print: (_, line) => void lines.push(line), publisher: npmRegistry, github: githubApi },
	);
	return { code, lines };
}

/** Содержимое всех файлов каталога, кроме node_modules и .git. */
function snapshot(dir: string): Record<string, string> {
	return Object.fromEntries(
		readdirSync(dir, { recursive: true, withFileTypes: true })
			.filter((e) => e.isFile())
			.map((e) => join(e.parentPath, e.name))
			.map((path) => [relative(dir, path), path] as const)
			.filter(([path]) => !/^(?:node_modules|\.git)\//.test(path))
			.toSorted(([a], [b]) => (a < b ? -1 : 1))
			.map(([path, full]) => [path, readFileSync(full, 'utf8')]),
	);
}

type Job = {
	uses?: string;
	permissions?: Perms;
	with?: Record<string, unknown>;
	steps?: (WorkflowStep & { uses?: string; name?: string })[];
};
type Workflow = { permissions?: Perms; jobs: Record<string, Job> };

describe.each<['public' | 'closed', string | undefined]>([
	['public', undefined],
	['closed', 'npm.pkg.github.com'],
])('созданный репозиторий: %s', (kind, registry) => {
	const root = mkdtempSync(join(tmpdir(), `stack-template-${kind}-`));
	createCanon({
		dir: root,
		package: '@acme/canon',
		command: 'acme',
		repo: 'acme/canon',
		...(registry === undefined ? {} : { registry }),
		engine: ENGINE,
	});
	const link = join(root, 'node_modules', ENGINE.name);
	mkdirSync(dirname(link), { recursive: true });
	symlinkSync(ENGINE_DIR, link);

	const files = snapshot(root);
	const text = (path: string): string => {
		const found = files[path];
		if (found === undefined) throw new Error(`нет файла ${path}`);
		return found;
	};
	const workflow = (path: string): Workflow => parseYaml(text(path)) as Workflow;
	// Свои workflow канона и те, что он кладёт потребителю.
	const workflows = Object.keys(files).filter((path) => path.endsWith('.yml'));

	// Репозиторий потребителя, который оставил шаг ci.yml, и вход канона в нём.
	let consumer = '';
	const entry = (...argv: string[]) =>
		runTool('bun', [join(root, 'packages/canon/src/cli.mjs'), ...argv], consumer);

	describe('ci.yml', () => {
		const steps = workflow('.github/workflows/ci.yml').jobs['ci']?.steps ?? [];
		// pnpm exec берёт команду из node_modules/.bin, которой без установки нет.
		const env = (over: Record<string, string>) =>
			testEnv({
				...fakeBin({ pnpm: `shift 2; exec bun '${ENGINE_DIR}/src/author-bin.mjs' "$@"` }).env,
				...over,
			});

		beforeAll(() => {
			const tmp = mkdtempSync(join(tmpdir(), 'stack-template-consumer-'));
			const step = runStep(
				steps.find((s) => s.run?.includes('cli.mjs init')),
				{ env: env({ TMPDIR: tmp }), cwd: root },
			);
			expect(step.status, step.stdout + step.stderr).toBe(0);
			const [made = ''] = readdirSync(tmp);
			consumer = join(tmp, made);
		});

		test('schema.json свежий: шаг зелёный, после правки настроек — красный', () => {
			const step = steps.find((s) => s.run?.includes('schema'));
			expect(step?.run).toBe('pnpm exec stack-engine schema --check');
			expect(runStep(step, { env: env({}), cwd: root }).status).toBe(0);

			const stale = mkdtempSync(join(tmpdir(), 'stack-template-stale-'));
			cpSync(root, stale, { recursive: true });
			appendFileSync(join(stale, 'packages/canon/schema.json'), ' ');
			const r = runStep(step, { env: env({}), cwd: stale });
			expect([r.status, r.stderr]).toStrictEqual([
				1,
				'packages/canon/schema.json is stale: run stack-engine schema\n',
			]);
		});

		test('пустой репозиторий принял канон: файлы на месте, check зелёный', () => {
			expect(Object.keys(snapshot(consumer))).toStrictEqual([
				'.acme.jsonc',
				'.editorconfig',
				'.github/workflows/acme-check.yml',
				'.github/workflows/acme-sync.yml',
				'.prototools',
				'package.json',
			]);
		});

		test('повторный sync ничего не меняет, правка файла канона краснит check', () => {
			const before = snapshot(consumer);
			const again = entry('sync');
			expect(again.status, again.ctx).toBe(0);
			expect(snapshot(consumer)).toStrictEqual(before);

			appendFileSync(join(consumer, '.editorconfig'), '# мимо канона\n');
			const drift = entry('check');
			expect(drift.status, drift.ctx).toBe(1);
			expect(drift.stderr).toContain('.editorconfig');
			expect(entry('sync').status).toBe(0);
			expect(snapshot(consumer)).toStrictEqual(before);
		});
	});

	test('actionlint принимает workflow репозитория и потребителя', () => {
		const dir = mkdtempSync(join(tmpdir(), 'stack-template-lint-'));
		mkdirSync(join(dir, WORKFLOWS), { recursive: true });
		// Локальный `uses: ./…` actionlint сверяет только внутри репозитория git.
		spawnSync('git', ['init', '-q', dir]);
		for (const path of workflows) cpSync(join(root, path), join(dir, WORKFLOWS, basename(path)));
		const r = runTool(protoBin('actionlint'), ['-no-color'], dir);
		expect({ status: r.status, stdout: r.stdout }, r.ctx).toStrictEqual({ status: 0, stdout: '' });
		expect(workflows).toHaveLength(5);
	}, 30_000);

	test('вызовы продукта: список точен, входы и секреты в рамках договора, права вызывающего не уже', () => {
		const calls = workflows.flatMap((path) => callsOf(path, text(path)));
		// Без ref — свой ci.yml из publish.yml.
		const ours = calls.filter((c) => c.ref !== null);
		expect(ours.map((c) => [c.from, c.target])).toStrictEqual([
			['.github/workflows/ci.yml', '.github/actions/setup/action.yml'],
			['.github/workflows/publish.yml', PUBLISH[kind]],
			['.github/workflows/rollout.yml', '.github/workflows/canon-rollout.yml'],
			[`${CANON_FILES}acme-check.yml`, '.github/workflows/check.yml'],
			[`${CANON_FILES}acme-sync.yml`, '.github/workflows/sync.yml'],
		]);
		expect(calls.filter((c) => c.ref === null).map((c) => [c.from, c.job])).toStrictEqual([
			['.github/workflows/publish.yml', 'checks'],
		]);
		for (const call of ours) {
			expect({
				from: call.from,
				ref: call.ref,
				problems: callProblems(call, contractOf(call.target)),
			}).toStrictEqual({ from: call.from, ref: 'v1', problems: [] });
			if (call.step !== null) continue;
			const wf = workflow(call.from);
			const ceiling = wf.jobs[call.job]?.permissions ?? wf.permissions;
			const requests = permissionRequests(basename(call.target));
			expect(requests.length).toBeGreaterThan(0);
			expect({
				from: call.from,
				excess: requests.flatMap((request) => excess(ceiling, request)),
			}).toStrictEqual({ from: call.from, excess: [] });
		}
	});

	test('право публикации — только у джоба публикации, проверки стоят до него', () => {
		const { permissions, jobs } = workflow('.github/workflows/publish.yml');
		expect(permissions).toStrictEqual({ contents: 'read' });
		expect(jobs['checks']).toStrictEqual({ uses: './.github/workflows/ci.yml' });
		expect(jobs['publish']).toMatchObject({
			needs: 'checks',
			permissions:
				kind === 'public'
					? { contents: 'read', 'id-token': 'write' }
					: { contents: 'read', packages: 'write' },
		});
	});

	test('гигиена workflow: permissions, concurrency и timeout-minutes на месте', () => {
		const own = new Map(workflows.map((path) => [`${WORKFLOWS}${basename(path)}`, text(path)]));
		expect(checkWorkflowHygiene(own)).toStrictEqual([]);
	});

	test('пакет уходит туда, где его ищут публикация и потребитель', () => {
		const [pkg, ...others] = releasePackages(root);
		expect(others).toStrictEqual([]);
		// Строка области — та, что setup пишет в npmrc джобы по входам registry и registry-scope.
		const calls = [
			workflow('.github/workflows/publish.yml').jobs['publish'],
			workflow(`${CANON_FILES}acme-check.yml`).jobs['check'],
			workflow(`${CANON_FILES}acme-sync.yml`).jobs['sync'],
		].map((job) => [job?.with?.['registry'], job?.with?.['registry-scope']]);
		if (registry === undefined) {
			expect(calls).toStrictEqual(Array.from({ length: 3 }, () => [undefined, undefined]));
			expect(pkg?.registry).toBeUndefined();
			return;
		}
		expect(calls).toStrictEqual(Array.from({ length: 3 }, () => [registry, '@acme']));
		const npmrc = parseNpmrc(`@acme:registry=https://${registry}/\n`, {});
		expect(publishTargets(releasePackages(root), npmrc)('@acme/canon')).toStrictEqual({
			url: `https://${registry}`,
		});
	});

	test('check-tag первого тега зелёный; version меняет манифест и каталог и возвращает их байт в байт', async () => {
		expect(await author(root, 'check-tag', 'v0.1.0')).toStrictEqual({ code: 0, lines: [] });
		expect((await author(root, 'version', '0.2.0')).code).toBe(0);
		const changed = snapshot(root);
		expect(Object.keys(files).filter((path) => changed[path] !== files[path])).toStrictEqual([
			'packages/canon/canon/catalogs.json',
			'packages/canon/package.json',
		]);
		expect(JSON.parse(changed['packages/canon/package.json'] ?? '')).toMatchObject({
			version: '0.2.0',
		});
		expect(JSON.parse(changed['packages/canon/canon/catalogs.json'] ?? '')).toStrictEqual({
			dev: { '@acme/canon': '0.2.0' },
		});
		// README ставит версию заглушки и возвращает 0.1.0 до первого тега.
		expect((await author(root, 'version', '0.1.0')).code).toBe(0);
		expect(snapshot(root)).toStrictEqual(files);
	});

	describe('README.md', () => {
		const readme = text('README.md');

		test('команды существуют', () => {
			const used = (program: string) =>
				[...readme.matchAll(new RegExp(`(?:exec |\`)${program} ([a-z][\\w-]*)`, 'g'))].map(
					(m) => m[1] ?? '',
				);
			const authors = used('stack-engine');
			expect(authors).toContain('version');
			expect(authors.filter((name) => !Object.hasOwn(AUTHOR_COMMANDS, name))).toStrictEqual([]);
			const consumers = used('acme');
			expect(new Set(consumers)).toStrictEqual(new Set(['sync', 'check', 'init']));
			expect(consumers.filter((name) => !Object.hasOwn(COMMANDS, name))).toStrictEqual([]);
		});

		test('назван каждый секрет, который читают workflow', () => {
			const secrets = new Set(
				workflows.flatMap((path) => [...text(path).matchAll(/secrets\.(\w+)/g)].map((m) => m[1])),
			);
			expect(secrets.size).toBe(kind === 'public' ? 2 : 4);
			for (const name of secrets) expect(readme).toContain(`gh secret set ${name} --repo acme/`);
		});

		test('ссылки на создание бота несут права и выключенный webhook', () => {
			const links = [...readme.matchAll(/\((https:\/\/github\.com\/[^)]*\/apps\/new[^)]*)\)/g)].map(
				(m) => new URL(m[1] ?? ''),
			);
			expect(links.map((url) => url.pathname)).toStrictEqual([
				'/organizations/acme/settings/apps/new',
				'/settings/apps/new',
			]);
			for (const url of links) {
				expect(Object.fromEntries(url.searchParams)).toStrictEqual({
					name: 'acme-canon-bot',
					url: 'https://github.com/acme/canon',
					public: 'false',
					webhook_active: 'false',
					actions: 'write',
					contents: 'write',
					pull_requests: 'write',
					workflows: 'write',
				});
			}
		});
	});

	test('пины шаблона — те же, что у этого репозитория', () => {
		const rootPins = parsePins(readFileSync(join(ROOT, '.prototools'), 'utf8'));
		const { proto, node, pnpm, bun } = rootPins;
		for (const path of ['.prototools', `${CANON_FILES}prototools`]) {
			expect(parsePins(text(path))).toStrictEqual({ proto, node, pnpm, bun } as typeof rootPins);
		}
		const manager = (json: string) =>
			(JSON.parse(json) as { packageManager: string }).packageManager;
		expect(manager(text('package.json'))).toBe(
			manager(readFileSync(join(ROOT, 'package.json'), 'utf8')),
		);
	});

	test('чужие actions — тех же версий, что в ci.yml этого репозитория', () => {
		const foreign = (source: string) =>
			new Set(
				[...source.matchAll(/uses: (\S+)/g)]
					.map((m) => m[1] ?? '')
					.filter((uses) => !/^(?:alxwlw\/stack\/|\.\/)/.test(uses)),
			);
		const here = foreign(readFileSync(join(ROOT, WORKFLOWS, 'ci.yml'), 'utf8'));
		const used = [...new Set(workflows.flatMap((path) => [...foreign(text(path))]))];
		expect(used.length).toBeGreaterThan(0);
		expect(used.filter((uses) => !here.has(uses))).toStrictEqual([]);
	});
});
