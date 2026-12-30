// Репозиторий, который пишет `stack-engine create`: его workflow зовут наши в рамках договора, проверка и выпуск
// проходят без сети. Движок подложен ссылкой, поэтому `pnpm install` не нужен.
import { spawnSync } from 'node:child_process';
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';

import { beforeAll, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { AUTHOR_COMMANDS, runAuthor } from '../packages/engine/src/author.ts';
import { parsePins } from '../packages/engine/src/canon.ts';
import { COMMANDS } from '../packages/engine/src/command.ts';
import { createCanon } from '../packages/engine/src/create.ts';
import { parseNpmrc } from '../packages/engine/src/npmrc.ts';
import { npmRegistry, publishTargets, releasePackages } from '../packages/engine/src/release.ts';
import { githubApi } from '../packages/engine/src/rollout.ts';
import { fakeBin, protoBin, ROOT, runTool, testEnv } from '../packages/engine/src/testkit.ts';
import { runStep, type WorkflowStep } from '../packages/engine/src/testkit-step.ts';
import { checkWorkflowHygiene } from '../packages/engine/src/workflow-hygiene.ts';
import {
	callProblems,
	callsOf,
	contractOf,
	excess,
	permissionRequests,
	type Perms,
	WORKFLOWS,
} from './testkit-calls.ts';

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
	needs?: string;
	if?: string;
	uses?: string;
	permissions?: Perms;
	with?: Record<string, unknown>;
	secrets?: Record<string, unknown>;
	steps?: (WorkflowStep & { uses?: string; name?: string })[];
};
type Workflow = {
	name?: string;
	on?: unknown;
	permissions?: Perms;
	concurrency?: unknown;
	jobs: Record<string, Job>;
};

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
				'AGENTS.md',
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

	describe('инструкции агентам', () => {
		const cli = (cwd: string, ...argv: string[]) =>
			runTool('bun', [join(root, 'packages/canon/src/cli.mjs'), ...argv], cwd);
		// Потребитель, принявший канон: свои файлы лежат в нём до первого sync.
		const connect = (own: Record<string, string> = {}): string => {
			const dir = mkdtempSync(join(tmpdir(), 'stack-template-agents-'));
			const all = { 'package.json': '{ "name": "consumer", "private": true }\n', ...own };
			for (const [path, content] of Object.entries(all)) writeFileSync(join(dir, path), content);
			for (const argv of [['init', '--profile', 'node'], ['sync']]) {
				const r = cli(dir, ...argv);
				expect(r.status, r.ctx).toBe(0);
			}
			return dir;
		};
		const read = (dir: string, path: string): string => readFileSync(join(dir, path), 'utf8');
		const source = (): string => text(`${CANON_FILES}agents.md`);
		const BEGIN = '<!-- BEGIN:acme - written by `acme sync`, edits here are overwritten -->';
		const block = (): string => `${BEGIN}\n\n${source().trim()}\n\n<!-- END:acme -->\n`;

		test('без файлов агентов: sync создаёт AGENTS.md с одним блоком, check зелёный', () => {
			const dir = connect();
			expect(read(dir, 'AGENTS.md')).toBe(block());
			expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
			const r = cli(dir, 'check');
			expect(r.status, r.ctx).toBe(0);
		});

		test('правка внутри блока — check красный и называет файл, после блока — зелёный', () => {
			const dir = connect();
			appendFileSync(join(dir, 'AGENTS.md'), '\nСвоё правило репозитория.\n');
			const outside = cli(dir, 'check');
			expect(outside.status, outside.ctx).toBe(0);

			const edited = read(dir, 'AGENTS.md').replace('## Shared toolchain', '## Our toolchain');
			writeFileSync(join(dir, 'AGENTS.md'), edited);
			const inside = cli(dir, 'check');
			expect(inside.status, inside.ctx).toBe(1);
			expect(inside.stderr).toContain('canon block in AGENTS.md differs from canon');
		});

		test('есть только CLAUDE.md: блок дописан в него, AGENTS.md не создан', () => {
			const dir = connect({ 'CLAUDE.md': '# Своё\n' });
			expect(read(dir, 'CLAUDE.md')).toBe(`# Своё\n\n${block()}`);
			expect(existsSync(join(dir, 'AGENTS.md'))).toBe(false);
			const r = cli(dir, 'check');
			expect(r.status, r.ctx).toBe(0);
		});

		test('текст блока: команда и пакет подставлены, каждый названный путь есть у потребителя', () => {
			const words = source();
			const quoted = [...words.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '');
			expect(quoted).toContain('@acme/canon');
			expect(quoted).toContain('acme sync');
			expect(quoted).toContain('pnpm exec acme check');
			// Пути — в кавычках и адресом ссылки на файл настроек; workflow названы именами внутри своего каталога.
			const linked = [...words.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1] ?? '');
			const paths = [...new Set([...quoted, ...linked])].filter(
				(q) => q !== '@acme/canon' && !q.includes(' ') && /^\.|\/|\.yml$/.test(q),
			);
			expect(paths.toSorted()).toStrictEqual([
				'.acme.jsonc',
				'.editorconfig',
				'.github/workflows',
				'.prototools',
				'acme-check.yml',
				'acme-sync.yml',
			]);
			const dir = connect();
			const there = (path: string) =>
				existsSync(join(dir, path.endsWith('.yml') ? `.github/workflows/${path}` : path));
			expect(paths.filter((path) => !there(path))).toStrictEqual([]);
			expect(words).toContain('https://github.com/acme/canon');
			// Заглушку «впишите сюда» прочёл бы агент потребителя.
			expect(words).not.toMatch(/__[A-Z]+__|TODO|your style here|fill in/i);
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

	test('право публикации — только у джоба публикации, остальным — чтение', () => {
		const rights = Object.fromEntries(
			workflows.map((path) => {
				const { permissions, jobs } = workflow(path);
				const own = Object.entries(jobs).map(([name, job]) => [name, job.permissions]);
				return [path, { top: permissions, jobs: Object.fromEntries(own) as unknown }];
			}),
		);
		const top = { contents: 'read' };
		const publish =
			kind === 'public'
				? { contents: 'read', 'id-token': 'write' }
				: { contents: 'read', packages: 'write' };
		expect(rights).toStrictEqual({
			'.github/workflows/ci.yml': { top, jobs: { ci: undefined } },
			'.github/workflows/publish.yml': { top, jobs: { checks: undefined, publish } },
			'.github/workflows/rollout.yml': { top, jobs: { dispatch: undefined } },
			[`${CANON_FILES}acme-check.yml`]: { top, jobs: { check: undefined } },
			[`${CANON_FILES}acme-sync.yml`]: { top, jobs: { sync: undefined } },
		});
	});

	// Договор вызова сверяет имена входов и секретов; когда workflow запускается и что в них передаёт — здесь, целиком.
	describe('проводка workflow', () => {
		const wiring = (path: string) => {
			const { on, concurrency, jobs } = workflow(path);
			return { on, concurrency, jobs };
		};
		const PRODUCT = 'alxwlw/stack/.github/workflows';
		const closed = registry === undefined ? {} : { registry, 'registry-scope': '@acme' };
		const readToken =
			registry === undefined ? {} : { 'registry-token': '${{ secrets.ACME_REGISTRY_TOKEN }}' };
		const bot = {
			'app-id': '${{ secrets.ACME_BOT_APP_ID }}',
			'app-private-key': '${{ secrets.ACME_BOT_PRIVATE_KEY }}',
		};
		// PR отменяет свой прежний прогон, push — нет.
		const perRun = {
			group:
				"${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}",
			'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
		};

		test('ci.yml: PR, push в main и вызов из publish.yml; шаг проверяет канон на пустом репозитории', () => {
			const { on, concurrency, jobs } = wiring('.github/workflows/ci.yml');
			expect(on).toStrictEqual({
				pull_request: null,
				push: { branches: ['main'] },
				workflow_call: null,
			});
			expect(concurrency).toStrictEqual(perRun);
			expect(jobs['ci']?.steps?.map((s) => s.run)).toStrictEqual([
				undefined,
				undefined,
				'pnpm exec stack-engine schema --check',
				[
					'repo="$(mktemp -d)"',
					`echo '{ "name": "consumer", "private": true }' > "$repo/package.json"`,
					'bun packages/canon/src/cli.mjs init --profile node --repo "$repo"',
					'bun packages/canon/src/cli.mjs sync --repo "$repo"',
					'bun packages/canon/src/cli.mjs check --repo "$repo"',
					'',
				].join('\n'),
			]);
		});

		test('publish.yml: по тегу версии, после проверок', () => {
			expect(wiring('.github/workflows/publish.yml')).toStrictEqual({
				on: { push: { tags: ['v[0-9]*.[0-9]*.[0-9]*'] } },
				concurrency: {
					group: '${{ github.workflow }}-${{ github.ref }}',
					'cancel-in-progress': false,
				},
				jobs: {
					checks: { uses: './.github/workflows/ci.yml' },
					publish:
						registry === undefined
							? {
									needs: 'checks',
									permissions: { contents: 'read', 'id-token': 'write' },
									uses: `${PRODUCT}/canon-publish.yml@v1`,
								}
							: {
									needs: 'checks',
									permissions: { contents: 'read', packages: 'write' },
									uses: `${PRODUCT}/canon-publish-registry.yml@v1`,
									with: closed,
									secrets: { 'registry-token': '${{ secrets.ACME_PUBLISH_TOKEN }}' },
								},
				},
			});
		});

		test('rollout.yml: после publish по тегу и руками, версия из входа или из имени тега', () => {
			const version = '${{ inputs.version || github.event.workflow_run.head_branch }}';
			expect(wiring('.github/workflows/rollout.yml')).toStrictEqual({
				on: {
					workflow_run: { workflows: ['publish'], types: ['completed'] },
					workflow_dispatch: {
						inputs: {
							version: {
								description: 'released version to send again, the name of its tag (v1.2.3)',
								type: 'string',
								required: true,
							},
						},
					},
				},
				concurrency: {
					group: `\${{ github.workflow }}-${version}`,
					'cancel-in-progress': false,
				},
				jobs: {
					dispatch: {
						if: "github.event_name == 'workflow_dispatch' || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push')",
						uses: `${PRODUCT}/canon-rollout.yml@v1`,
						with: {
							version,
							'wave-size': '${{ vars.ROLLOUT_WAVE_SIZE }}',
							'wave-pause-minutes': '${{ vars.ROLLOUT_WAVE_PAUSE_MINUTES }}',
						},
						secrets: bot,
					},
				},
			});
			// workflow_run узнаёт publish.yml по имени.
			expect(workflow('.github/workflows/publish.yml').name).toBe('publish');
		});

		test('check у потребителя: пакет, команда и файл настроек канона; закрытый — с реестром и токеном чтения', () => {
			expect(wiring(`${CANON_FILES}acme-check.yml`)).toStrictEqual({
				on: { pull_request: null, push: { branches: ['main'] } },
				concurrency: perRun,
				jobs: {
					check: {
						uses: `${PRODUCT}/check.yml@v1`,
						with: { package: '@acme/canon', command: 'acme', config: '.acme.jsonc', ...closed },
						...(registry === undefined ? {} : { secrets: readToken }),
					},
				},
			});
		});

		test('sync у потребителя: версия из запуска, ключи бота; закрытый — с реестром и токеном чтения', () => {
			expect(wiring(`${CANON_FILES}acme-sync.yml`)).toStrictEqual({
				on: {
					workflow_dispatch: {
						inputs: {
							version: {
								description: 'released version of the canon, 1.2.3',
								type: 'string',
								required: true,
							},
						},
					},
				},
				concurrency: {
					group: '${{ github.workflow }}-${{ github.run_id }}',
					'cancel-in-progress': false,
				},
				jobs: {
					sync: {
						uses: `${PRODUCT}/sync.yml@v1`,
						with: { version: '${{ inputs.version }}', package: '@acme/canon', ...closed },
						secrets: { ...bot, ...readToken },
					},
				},
			});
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

		// Без каталога `pnpm add` пишет диапазон, и первый же check красный (inline-version).
		test('подключение: пакет встаёт в каталог dev, оба условия названы до команды', () => {
			const add = '\npnpm add -D --save-catalog-name=dev @acme/canon\n';
			expect(readme).toContain(add);
			const before = readme.slice(readme.indexOf('Connect a repository'), readme.indexOf(add));
			expect(before).toContain('pnpm 10.12.1 or later');
			// Свежий выпуск pnpm не ставит: своё правило репозитория или переход с pnpm 10 на пин канона.
			const words = before.replaceAll('\n', ' ');
			expect(words).toContain('sets `minimumReleaseAge`, or it is still on pnpm 10,');
			expect(words).toContain("add `'@acme/canon'` to `minimumReleaseAgeExclude`");
		});

		test.each([
			['без перевода строки в конце', 'engine-strict=true'],
			['с переводом строки', 'engine-strict=true\n'],
			['пустой', ''],
		])('подключение: область встаёт в .npmrc своей строкой, файл %s', (_name, before) => {
			const commands = readme.split('\n').filter((line) => line.endsWith('>> .npmrc'));
			expect(commands).toHaveLength(registry === undefined ? 0 : 1);
			if (registry === undefined) return;
			const dir = mkdtempSync(join(tmpdir(), 'stack-template-npmrc-'));
			writeFileSync(join(dir, '.npmrc'), before);
			expect(runStep({ run: commands[0] ?? '' }, { env: testEnv(), cwd: dir }).status).toBe(0);
			const npmrc = readFileSync(join(dir, '.npmrc'), 'utf8');
			expect(npmrc.split('\n').filter((line) => line !== '')).toStrictEqual([
				...before.split('\n').filter((line) => line !== ''),
				`@acme:registry=https://${registry}`,
			]);
			expect(parseNpmrc(npmrc, {}).scopeRegistry('@acme/canon')).toBe(`https://${registry}`);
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

test('руководство «A canon created earlier»: фрагмент — YAML с тем же if, что в шаблоне rollout.yml', () => {
	type Rollout = { jobs: { dispatch: { if: string } } };
	const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
	const section =
		read('docs/canon-author.md').split('\n### A canon created earlier\n')[1]?.split('\n## ')[0] ??
		'';
	const blocks = [...section.matchAll(/^```yaml\n([\s\S]*?)^```$/gm)].map((m) => m[1] ?? '');
	expect(blocks).toHaveLength(1);
	const template = parseYaml(
		read('packages/engine/template/common/_github/workflows/rollout.yml'),
	) as Rollout;
	expect((parseYaml(blocks[0] ?? '') as Rollout).jobs?.dispatch?.if).toBe(
		template.jobs.dispatch.if,
	);
});

test('руководство «Instructions for agents»: запись манифеста — та, что в шаблоне', () => {
	const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
	const section =
		read('docs/canon-author.md').split('\n## Instructions for agents\n')[1]?.split('\n## ')[0] ??
		'';
	const blocks = [...section.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((m) => m[1] ?? '');
	const manifest = JSON.parse(
		read('packages/engine/template/common/packages/canon/canon/manifest.json'),
	) as { files: { strategy?: string }[] };
	expect(JSON.parse(blocks[0] ?? 'null')).toStrictEqual(
		manifest.files.find((entry) => entry.strategy === 'block') ?? {},
	);
});
