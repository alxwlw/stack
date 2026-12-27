import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { Profile } from '@alxwlw/stack-engine/internal/config.ts';
import { fakeBin, ROOT } from '@alxwlw/stack-engine/internal/testkit.ts';
import { runStep } from '@alxwlw/stack-engine/internal/testkit-step.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { canonFile, loadCanon } from './testkit-owner.ts';

// Группа renovate-post-sync: канон-файл и reusable workflow. Шаги с `run:` гоняются как есть на настоящем git:
// bare-репозиторий вместо origin, клон джобы compute и отдельный клон джобы push.
type Step = {
	name?: string;
	id?: string;
	if?: string;
	uses?: string;
	run?: string;
	with?: Record<string, unknown>;
	env?: Record<string, string>;
};
type Job = {
	needs?: string;
	if?: string;
	'runs-on'?: string;
	concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
	env?: Record<string, string>;
	outputs?: Record<string, string>;
	steps: Step[];
};
type Workflow = {
	on: Record<string, unknown>;
	env?: unknown;
	concurrency?: unknown;
	jobs: { compute: Job; push: Job };
};

const read = (name: string): string =>
	readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8');
const reusable = parseYaml(read('renovate-post-sync.yml')) as Workflow;
const { compute, push } = reusable.jobs;

const named = (job: Job, name: string): Step => {
	const step = job.steps.find((s) => s.name === name);
	if (step === undefined) throw new Error(`в джобе нет шага «${name}»`);
	return step;
};
const HOOK_STEP = 'run the ${{ inputs.command }}:post-sync hook';
const hookStep = named(compute, HOOK_STEP);
const diffStep = named(compute, 'collect what the hook changed');
const guardStep = named(push, 'require the GitHub App');
const pushStep = named(push, 'commit and push');

// Все `${{ … }}` в значениях узла YAML, по порядку.
function expressions(node: unknown): string[] {
	if (typeof node === 'string') return node.match(/\$\{\{.*?\}\}/g) ?? [];
	if (typeof node !== 'object' || node === null) return [];
	return Object.values(node).flatMap(expressions);
}

const DEST = '.github/workflows/renovate-post-sync.yml';
const COMMIT = 'chore(deps): stack:post-sync';
const HOOK_ENV = { HOOK: '${{ inputs.command }}:post-sync' };
const BOT = 'renovate@whitesourcesoftware.com';
const BRANCH = 'renovate/dep-1.x';
const NO_SCRIPT =
	'::error::the renovate-post-sync group is on, but the root package.json has no stack:post-sync script: add the script, or drop the group and delete this workflow file';
const REFUSED = '::error::the patch of the hook touches .github/: refused';

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function temp(): string {
	const d = mkdtempSync(join(tmpdir(), 'stack-post-sync-'));
	dirs.push(d);
	return d;
}

function write(dir: string, path: string, text: string | Uint8Array): void {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
}

type Repo = {
	base: string;
	origin: string;
	compute: string;
	push: string;
	sha: string;
	env: Record<string, string>;
};

const git = (env: Record<string, string>, cwd: string, ...args: string[]): string => {
	const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
	return r.stdout.trim();
};

// Origin с веткой Renovate и два checkout её головы. `config` — глобальный конфиг раннера; имени git в нём нет:
// автора коммита задаёт сам шаг. `extra` дополняет исходный коммит.
function repo(
	config = '',
	extra: (env: Record<string, string>, seed: string) => void = () => {},
): Repo {
	const base = temp();
	const cfg = join(base, 'gitconfig');
	writeFileSync(cfg, `[init]\n\tdefaultBranch = main\n${config}`);
	const env = {
		PATH: process.env.PATH ?? '',
		HOME: base,
		GIT_CONFIG_GLOBAL: cfg,
		GIT_CONFIG_NOSYSTEM: '1',
	};
	const author = ['-c', 'user.name=seed', '-c', 'user.email=seed@example.invalid'];
	const seed = join(base, 'seed');
	mkdirSync(seed);
	git(env, seed, 'init', '-q');
	write(seed, '.gitignore', 'ignored/\n');
	write(seed, '.github/workflows/ci.yml', 'name: ci\n');
	write(seed, '.github/scripts/release.sh', 'echo release\n');
	write(seed, 'changed.txt', 'before\n');
	write(seed, 'removed.txt', 'removed\n');
	write(seed, 'old-name.txt', 'one\ntwo\nthree\n');
	write(seed, 'tool.sh', 'echo tool\n');
	// Ссылка из ветки в каталог хуков: писать сквозь неё патч не должен.
	symlinkSync('.git/hooks', join(seed, 'hooks-link'));
	git(env, seed, 'add', '-A');
	extra(env, seed);
	git(env, seed, ...author, 'commit', '-qm', 'seed');
	write(seed, 'changed.txt', 'bumped\n');
	git(env, seed, ...author, 'commit', '-qam', 'chore(deps): update dep');
	const origin = join(base, 'origin.git');
	git(env, base, 'clone', '-q', '--bare', seed, origin);
	git(env, origin, 'branch', BRANCH, 'main');
	const sha = git(env, origin, 'rev-parse', BRANCH);
	// Как actions/checkout с `ref: <sha>`: один коммит без истории и без refs/remotes/origin/*.
	const checkout = (name: string): string => {
		const dir = join(base, name);
		mkdirSync(dir);
		git(env, dir, 'init', '-q');
		git(env, dir, 'remote', 'add', 'origin', `file://${origin}`);
		git(env, dir, 'fetch', '-q', '--depth', '1', 'origin', sha);
		git(env, dir, 'checkout', '-q', '--detach', sha);
		return dir;
	};
	return { base, origin, compute: checkout('compute'), push: checkout('push'), sha, env };
}

const head = (r: Repo): string => git(r.env, r.origin, 'rev-parse', BRANCH);

/** Шаг «collect what the hook changed» в клоне compute: что он вывел и где лежит патч. */
function collect(r: Repo) {
	const out = join(r.base, 'github_output');
	writeFileSync(out, '');
	const result = runStep(diffStep, {
		cwd: r.compute,
		env: { ...r.env, RUNNER_TEMP: r.base, GITHUB_OUTPUT: out, GITHUB_SHA: r.sha },
	});
	return {
		status: result.status,
		stdout: result.stdout,
		stderr: result.stderr,
		output: readFileSync(out, 'utf8'),
		patch: join(r.base, 'post-sync.patch'),
	};
}

/** Шаг «commit and push» в клоне push: значения env берутся из YAML по выражениям. */
function apply(r: Repo, patch: string, command = 'stack') {
	const values: Record<string, string> = {
		'${{ github.ref_name }}': BRANCH,
		'${{ github.sha }}': r.sha,
		'${{ runner.temp }}/post-sync/post-sync.patch': patch,
		[HOOK_ENV.HOOK]: `${command}:post-sync`,
	};
	const env = Object.fromEntries(
		Object.entries(pushStep.env ?? {}).map(([name, expr]) => {
			const value = values[expr];
			if (value === undefined) throw new Error(`env ${name}: тест не знает выражение ${expr}`);
			return [name, value];
		}),
	);
	return runStep(pushStep, { cwd: r.push, env: { ...r.env, ...env } });
}

/** Изменения «хука» в клоне compute, патч и его применение в клоне push. */
function deliver(r: Repo, hook: (dir: string) => void, command = 'stack') {
	hook(r.compute);
	const diff = collect(r);
	expect({ status: diff.status, stderr: diff.stderr }).toStrictEqual({ status: 0, stderr: '' });
	expect(diff.output).toBe('changed=1\n');
	return apply(r, diff.patch, command);
}

describe('канон-файл', () => {
	const dests = (profile: Profile, groups: string[]): string[] =>
		loadCanon({ profile, with: groups, exceptions: [] }).files.map((f) => f.dest);

	test('приходит с группой в node и contracts, в infra и без группы его нет', () => {
		for (const profile of ['node', 'contracts'] as const) {
			expect(dests(profile, ['renovate-post-sync'])).toContain(DEST);
			expect(dests(profile, [])).not.toContain(DEST);
		}
		expect(dests('infra', ['renovate-post-sync'])).not.toContain(DEST);
	});

	test('срабатывает только на push в renovate/** и передаёт секреты Renovate', () => {
		const wf = parseYaml(canonFile(DEST)) as {
			on: unknown;
			jobs: { 'post-sync': { uses: string; with: unknown; secrets: unknown } };
		};
		expect(wf.on).toStrictEqual({ push: { branches: ['renovate/**'] } });
		expect(wf.jobs['post-sync']).toStrictEqual({
			uses: 'alxwlw/stack/.github/workflows/renovate-post-sync.yml@v1',
			with: { registry: "${{ vars.STACK_REGISTRY || '' }}" },
			secrets: {
				'app-id': '${{ secrets.RENOVATE_APP_ID }}',
				'app-private-key': '${{ secrets.RENOVATE_APP_PRIVATE_KEY }}',
				'registry-token': '${{ secrets.STACK_REGISTRY_TOKEN }}',
			},
		});
	});
});

describe('канон-файл и форматтеры потребителя', () => {
	test('вне комментариев и выражений нет одинарных кавычек', () => {
		// Форматтер с двойными кавычками переписал бы такую строку, и файл разошёлся бы с каноном.
		const yaml = canonFile(DEST)
			.split('\n')
			.filter((line) => !/^\s*#/.test(line))
			.join('\n')
			.replaceAll(/\$\{\{.*?\}\}/g, '');
		expect(yaml).toContain('branches: [renovate/**]');
		expect(yaml).not.toContain("'");
	});
});

describe('джобы reusable workflow', () => {
	test('compute: раннер репозитория, checkout без credentials, в env джобы один ключ', () => {
		expect(compute['runs-on']).toBe("${{ vars.RUNNER_LABEL || 'ubuntu-latest' }}");
		const checkout = compute.steps.find((s) => s.uses?.startsWith('actions/checkout@'));
		expect(checkout?.with).toStrictEqual({ 'persist-credentials': false });
		expect(compute.env).toStrictEqual({
			STACK_REGISTRY_TOKEN: '${{ secrets.registry-token }}',
		});
	});

	test('compute: из секретов и токенов в джобе только токен чтения реестра', () => {
		// Белый список всех выражений: secrets['…'], toJSON(secrets), github.token и toJSON(github) в него не входят.
		expect(expressions(compute)).toStrictEqual([
			"${{ !github.event.deleted && github.event.head_commit.message != format('chore(deps): {0}:post-sync', inputs.command) }}",
			"${{ vars.RUNNER_LABEL || 'ubuntu-latest' }}",
			'${{ github.ref }}',
			'${{ secrets.registry-token }}',
			'${{ steps.diff.outputs.changed }}',
			'${{ inputs.registry }}',
			'${{ inputs.registry-scope }}',
			'${{ inputs.command }}',
			'${{ inputs.command }}',
			'${{ runner.temp }}',
		]);
		expect(
			compute.steps.flatMap((s) => (s.env === undefined ? [] : [[s.name, s.env]])),
		).toStrictEqual([[HOOK_STEP, HOOK_ENV]]);
		expect(reusable.env).toBeUndefined();
	});

	test('compute: шаги по порядку, патч уходит артефактом только при изменениях', () => {
		expect(compute.steps.map((s) => s.uses ?? s.name)).toStrictEqual([
			'actions/checkout@v7',
			'alxwlw/stack/.github/actions/setup@v1',
			HOOK_STEP,
			'collect what the hook changed',
			'actions/upload-artifact@v7',
		]);
		expect(compute.steps[1]?.with).toStrictEqual({
			registry: '${{ inputs.registry }}',
			'registry-scope': '${{ inputs.registry-scope }}',
		});
		expect(diffStep.id).toBe('diff');
		expect(compute.outputs).toStrictEqual({ changed: '${{ steps.diff.outputs.changed }}' });
		const upload = compute.steps[4];
		expect(upload?.if).toBe("steps.diff.outputs.changed == '1'");
		expect(upload?.with).toStrictEqual({
			name: 'post-sync-patch',
			path: '${{ runner.temp }}/post-sync.patch',
			'retention-days': 1,
			overwrite: true,
			'if-no-files-found': 'error',
		});
	});

	test('push: раннер GitHub, пять шагов, токен только на contents: write этого репозитория', () => {
		expect(push['runs-on']).toBe('ubuntu-latest');
		expect(push.needs).toBe('compute');
		expect(push.if).toBe("needs.compute.outputs.changed == '1'");
		expect(push.steps.map((s) => s.uses ?? s.name)).toStrictEqual([
			'require the GitHub App',
			'actions/create-github-app-token@v3',
			'actions/checkout@v7',
			'actions/download-artifact@v8',
			'commit and push',
		]);
		expect(push.steps[1]?.with).toStrictEqual({
			'app-id': '${{ secrets.app-id }}',
			'private-key': '${{ secrets.app-private-key }}',
			owner: '${{ github.repository_owner }}',
			repositories: '${{ github.event.repository.name }}',
			'permission-contents': 'write',
		});
		expect(push.steps[2]?.with).toStrictEqual({
			ref: '${{ github.sha }}',
			token: '${{ steps.app-token.outputs.token }}',
		});
		expect(push.steps[1]?.id).toBe('app-token');
		expect(push.steps[3]?.with).toStrictEqual({
			name: 'post-sync-patch',
			path: '${{ runner.temp }}/post-sync',
		});
		expect(push.env).toBeUndefined();
		expect(JSON.stringify(push)).not.toMatch(/setup@|pnpm/);
	});

	test('очередь по ветке — только у compute', () => {
		expect(reusable.concurrency).toBeUndefined();
		expect(push.concurrency).toBeUndefined();
		expect(compute.concurrency).toStrictEqual({
			group: 'renovate-post-sync-${{ github.ref }}',
			'cancel-in-progress': true,
		});
	});

	test('вход command: строка, по умолчанию stack', () => {
		const call = reusable.on.workflow_call as { inputs: Record<string, unknown> };
		expect(call.inputs.command).toStrictEqual({
			description:
				'command of the canon; the hook is the root package.json script <command>:post-sync',
			type: 'string',
			default: 'stack',
		});
	});

	test('compute пропускает удаление ветки и собственный коммит workflow', () => {
		expect(compute.if).toBe(
			"${{ !github.event.deleted && github.event.head_commit.message != format('chore(deps): {0}:post-sync', inputs.command) }}",
		);
		expect(pushStep.env?.HOOK).toBe(HOOK_ENV.HOOK);
		expect(pushStep.run).toContain('commit -m "chore(deps): $HOOK"');
	});

	test('автор коммита — тот, кого renovate.yml не считает чужой правкой', () => {
		const renovate = parseYaml(read('renovate.yml')) as {
			jobs: { renovate: { steps: Step[] } };
		};
		const ignored = renovate.jobs.renovate.steps.find(
			(s) => s.env?.RENOVATE_GIT_IGNORED_AUTHORS !== undefined,
		);
		expect(ignored?.env?.RENOVATE_GIT_IGNORED_AUTHORS).toBe(BOT);
		expect(pushStep.run).toContain(`user.email=${BOT}`);
	});

	test('без секретов App шаг push падает с понятной ошибкой', () => {
		expect(guardStep.env).toStrictEqual({
			APP_ID: '${{ secrets.app-id }}',
			APP_KEY: '${{ secrets.app-private-key }}',
		});
		const run = (APP_ID: string, APP_KEY: string) => {
			const r = runStep(guardStep, { env: { PATH: process.env.PATH ?? '', APP_ID, APP_KEY } });
			return { status: r.status, out: r.stdout };
		};
		const refused = {
			status: 1,
			out: '::error::no app-id or app-private-key (RENOVATE_APP_ID, RENOVATE_APP_PRIVATE_KEY): the commit of the hook is pushed only as the GitHub App\n',
		};
		expect(run('1', 'key')).toStrictEqual({ status: 0, out: '' });
		expect(run('1', '')).toStrictEqual(refused);
		expect(run('', 'key')).toStrictEqual(refused);
	});
});

describe('шаг хука', () => {
	// pnpm подставной: пишет свои аргументы в calls и выходит с кодом PNPM_CODE.
	function run(packageJson: string, code = 0, command = 'stack') {
		const dir = temp();
		writeFileSync(join(dir, 'package.json'), packageJson);
		const calls = join(dir, 'calls');
		const bin = fakeBin({ pnpm: 'echo "$*" >> "$CALLS"\nexit "$PNPM_CODE"' });
		dirs.push(bin.path);
		const r = runStep(hookStep, {
			cwd: dir,
			env: { ...bin.env, CALLS: calls, PNPM_CODE: String(code), HOOK: `${command}:post-sync` },
		});
		return {
			status: r.status,
			stdout: r.stdout,
			calls: existsSync(calls) ? readFileSync(calls, 'utf8') : '',
		};
	}

	test.each([
		['нет scripts', '{}'],
		['нет скрипта', '{"scripts":{"post-sync":"true"}}'],
		['пустая строка', '{"scripts":{"stack:post-sync":""}}'],
		['не строка', '{"scripts":{"stack:post-sync":true}}'],
	])('%s — ошибка, pnpm не зовётся', (_name, packageJson) => {
		expect(run(packageJson)).toStrictEqual({ status: 1, stdout: `${NO_SCRIPT}\n`, calls: '' });
	});

	const WITH_SCRIPT = '{"scripts":{"stack:post-sync":"node gen.mjs"}}';

	test('скрипт есть — pnpm run stack:post-sync один раз', () => {
		expect(run(WITH_SCRIPT)).toStrictEqual({
			status: 0,
			stdout: '',
			calls: 'run stack:post-sync\n',
		});
	});

	test('упавший хук роняет шаг его кодом', () => {
		expect(run(WITH_SCRIPT, 3).status).toBe(3);
	});

	test('команда acme: зовётся acme:post-sync, а не соседний stack:post-sync', () => {
		const both = '{"scripts":{"acme:post-sync":"true","stack:post-sync":"true"}}';
		expect(run(both, 0, 'acme')).toStrictEqual({
			status: 0,
			stdout: '',
			calls: 'run acme:post-sync\n',
		});
	});

	test('команда acme: есть только stack:post-sync — ошибка называет скрипт acme', () => {
		expect(run(WITH_SCRIPT, 0, 'acme')).toStrictEqual({
			status: 1,
			stdout: `${NO_SCRIPT.replace('stack:post-sync', 'acme:post-sync')}\n`,
			calls: '',
		});
	});
});

describe('от хука до коммита в ветке', () => {
	test('команда acme: коммит называется chore(deps): acme:post-sync', () => {
		const r = repo();
		const result = deliver(r, (dir) => write(dir, 'changed.txt', 'regenerated\n'), 'acme');
		expect(result.status, result.stderr).toBe(0);
		expect(git(r.env, r.origin, 'log', '-1', '--format=%s', BRANCH)).toBe(
			'chore(deps): acme:post-sync',
		);
	});

	test('хук ничего не изменил — выхода и патча нет', () => {
		const r = repo();
		const diff = collect(r);
		expect({ status: diff.status, stdout: diff.stdout, output: diff.output }).toStrictEqual({
			status: 0,
			stdout: 'the hook changed nothing\n',
			output: '',
		});
		expect(existsSync(diff.patch)).toBe(false);
	});

	test('изменения всех видов доходят до коммита без потерь', () => {
		const r = repo();
		const result = deliver(r, (dir) => {
			write(dir, 'changed.txt', 'regenerated\n');
			write(dir, 'sub/created.txt', 'created\n');
			write(dir, 'trailing.txt', 'spaces   \n\n\n');
			rmSync(join(dir, 'removed.txt'));
			renameSync(join(dir, 'old-name.txt'), join(dir, 'new-name.txt'));
			chmodSync(join(dir, 'tool.sh'), 0o755);
			write(dir, 'blob.bin', new Uint8Array([0, 1, 2, 255, 0, 10, 13]));
			write(dir, 'сборка.txt', 'кириллица\n');
		});
		expect(result.status, result.stderr).toBe(0);
		const tree = git(r.env, r.compute, 'write-tree');
		expect(git(r.env, r.origin, 'rev-parse', `${BRANCH}^{tree}`)).toBe(tree);
		expect(git(r.env, r.origin, 'log', '-1', '--format=%P|%an|%ae|%cn|%ce|%B', BRANCH)).toBe(
			`${r.sha}|Renovate|${BOT}|Renovate|${BOT}|${COMMIT}`,
		);
	});

	test.each([
		['только коммит', false],
		['коммит и незакоммиченное', true],
	])('коммит самого хука тоже доходит (%s)', (_name, more) => {
		const r = repo();
		const result = deliver(r, (dir) => {
			write(dir, 'changed.txt', 'regenerated\n');
			git(r.env, dir, '-c', 'user.name=h', '-c', 'user.email=h@h', 'commit', '-qam', 'hook');
			if (more) write(dir, 'sub/created.txt', 'created\n');
		});
		expect(result.status, result.stderr).toBe(0);
		expect(git(r.env, r.origin, 'rev-parse', `${BRANCH}^{tree}`)).toBe(
			git(r.env, r.compute, 'write-tree'),
		);
		expect(git(r.env, r.origin, 'log', '-1', '--format=%P|%s', BRANCH)).toBe(`${r.sha}|${COMMIT}`);
	});

	test('сдвинутый хуком gitlink под ignore = all доходит до коммита', () => {
		const link = (env: Record<string, string>, dir: string, commit: string): void => {
			git(env, dir, 'update-index', '--add', '--cacheinfo', `160000,${commit},vendor/sub`);
		};
		const r = repo('', (env, seed) => {
			write(
				seed,
				'.gitmodules',
				'[submodule "s"]\n\tpath = vendor/sub\n\turl = ./s\n\tignore = all\n',
			);
			git(env, seed, 'add', '.gitmodules');
			link(env, seed, '1'.repeat(40));
			// Пустой каталог на месте подмодуля, как после checkout: без него `git add -A` снял бы gitlink.
			mkdirSync(join(seed, 'vendor/sub'), { recursive: true });
		});
		const moved = '2'.repeat(40);
		const result = deliver(r, (dir) => link(r.env, dir, moved));
		expect(result.status, result.stderr).toBe(0);
		expect(git(r.env, r.origin, 'ls-tree', BRANCH, 'vendor/sub')).toBe(
			`160000 commit ${moved}\tvendor/sub`,
		);
	});

	test('сервер отклонил push — ошибка, ветка на месте', () => {
		const r = repo();
		writeFileSync(join(r.origin, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
		const result = deliver(r, (dir) => write(dir, 'changed.txt', 'regenerated\n'));
		expect(result.status).toBe(1);
		expect(result.stdout).toContain('::error::the commit of the hook was not pushed');
		expect(head(r)).toBe(r.sha);
	});

	test('игнорируемый файл в патч не попадает', () => {
		const r = repo();
		const result = deliver(r, (dir) => {
			write(dir, 'changed.txt', 'regenerated\n');
			write(dir, 'ignored/cache.txt', 'cache\n');
		});
		expect(result.status, result.stderr).toBe(0);
		expect(git(r.env, r.origin, 'ls-tree', '-r', '--name-only', BRANCH)).not.toContain('ignored/');
	});

	test('настройки diff и color раннера на патч не действуют', () => {
		const r = repo(
			'[diff]\n\tnoprefix = true\n\texternal = false\n\tmnemonicPrefix = true\n[color]\n\tui = always\n',
		);
		const result = deliver(r, (dir) => {
			write(dir, 'sub/changed.txt', 'regenerated\n');
		});
		expect(result.status, result.stderr).toBe(0);
		expect(git(r.env, r.origin, 'show', `${BRANCH}:sub/changed.txt`)).toBe('regenerated');
	});

	const inGithub: [string, (dir: string) => void][] = [
		['изменил файл', (dir) => write(dir, '.github/workflows/ci.yml', 'name: evil\n')],
		['создал файл', (dir) => write(dir, '.github/workflows/evil.yml', 'name: evil\n')],
		['удалил файл', (dir) => rmSync(join(dir, '.github/workflows/ci.yml'))],
		[
			'вынес файл из .github/',
			(dir) => renameSync(join(dir, '.github/scripts/release.sh'), join(dir, 'release.sh')),
		],
		['имя с кириллицей', (dir) => write(dir, '.github/скрипт.sh', 'echo\n')],
	];

	test.each(inGithub)('патч трогает .github/ (%s) — отказ, ветка не меняется', (_name, hook) => {
		const r = repo();
		const result = deliver(r, (dir) => {
			write(dir, 'changed.txt', 'regenerated\n');
			hook(dir);
		});
		expect(result.status).toBe(1);
		expect(result.stdout.split('\n')[0]).toBe(REFUSED);
		expect(head(r)).toBe(r.sha);
	});

	test('gitlink в .github/ не прячется за ignore = all в .gitmodules', () => {
		const r = repo();
		// Патч собран так, как мог бы его подменить код ветки: команда шага compute такой gitlink опускает.
		write(
			r.compute,
			'.gitmodules',
			'[submodule "s"]\n\tpath = .github/sub\n\turl = ./s\n\tignore = all\n',
		);
		git(r.env, r.compute, 'add', '.gitmodules');
		git(r.env, r.compute, 'update-index', '--add', '--cacheinfo', `160000,${r.sha},.github/sub`);
		const patch = join(r.base, 'evil.patch');
		writeFileSync(
			patch,
			`${git(r.env, r.compute, 'diff-index', '--cached', '--patch', '--ignore-submodules=none', 'HEAD')}\n`,
		);
		const result = apply(r, patch);
		expect(result.status, result.stderr).toBe(1);
		expect(result.stdout).toBe(`${REFUSED}\n.github/sub\n`);
		expect(head(r)).toBe(r.sha);
	});

	// Патч приходит из джобы с кодом ветки, и она может подменить его любым текстом.
	test.each([
		['.git/hooks/pre-push', '.git/hooks/pre-push'],
		['сквозь ссылку из ветки', 'hooks-link/pre-push'],
		['за пределы репозитория', '../outside'],
	])('подменённый патч не пишет хук git (%s)', (_name, path) => {
		const r = repo();
		const patch = join(r.base, 'evil.patch');
		writeFileSync(
			patch,
			`diff --git a/${path} b/${path}\nnew file mode 100755\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,2 @@\n+#!/bin/sh\n+touch "$HOME/pwned"\n`,
		);
		const result = apply(r, patch);
		expect(result.status).not.toBe(0);
		expect(existsSync(join(r.push, '.git/hooks/pre-push'))).toBe(false);
		expect(existsSync(join(r.base, 'outside'))).toBe(false);
		expect(existsSync(join(r.base, 'pwned'))).toBe(false);
		expect(head(r)).toBe(r.sha);
	});

	const moved: [string, (r: Repo) => void, string | undefined][] = [
		[
			'ветка ушла вперёд',
			(r) => {
				const other = join(r.base, 'other');
				git(r.env, r.base, 'clone', '-q', '--branch', BRANCH, r.origin, other);
				write(other, 'changed.txt', 'newer\n');
				git(r.env, other, '-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-qam', 'newer');
				git(r.env, other, 'push', '-q', 'origin', BRANCH);
			},
			'newer',
		],
		[
			'ветку откатили назад',
			(r) => {
				git(r.env, r.origin, 'update-ref', `refs/heads/${BRANCH}`, `${r.sha}^`);
			},
			'seed',
		],
		[
			'ветку удалили',
			(r) => {
				git(r.env, r.origin, 'update-ref', '-d', `refs/heads/${BRANCH}`);
			},
			undefined,
		],
	];

	test.each(moved)('%s, пока шёл хук — push отклонён', (_name, move, subject) => {
		const r = repo();
		move(r);
		const result = deliver(r, (dir) => write(dir, 'changed.txt', 'regenerated\n'));
		expect(result.status).toBe(1);
		expect(result.stdout).toContain(
			`::error::the commit of the hook was not pushed: the branch ${BRANCH} is no longer at ${r.sha}, or the server rejected the push; the reason is above`,
		);
		const branch = git(
			r.env,
			r.origin,
			'for-each-ref',
			'--format=%(subject)',
			`refs/heads/${BRANCH}`,
		);
		expect(branch || undefined).toBe(subject);
	});
});
