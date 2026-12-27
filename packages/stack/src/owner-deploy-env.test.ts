import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	fakeBin,
	git,
	isolateGitConfig,
	protoBin,
	repoDir,
	runTool,
	testEnv,
} from '@alxwlw/stack-engine/internal/testkit.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { canonFile } from './testkit-owner.ts';

const BRANCH = 'env/staging';
const IMAGES = 'ghcr.io/x/api:staging ghcr.io/x/admin:staging';
const TIMEOUT = 30_000;

// Подставной docker пишет свои аргументы в журнал; FAKE_DOCKER_FAIL=1 роняет `imagetools create`,
// FAKE_DOCKER_FAIL_ON=<подстрока аргументов> — только вызов, в котором она есть.
// RACE_SHA: до записи первого вызова целиком отрабатывает второй запуск скрипта (RACE_SCRIPT) для этого коммита.
const FAKE_DOCKER = [
	'if [ -n "${RACE_SHA:-}" ] && [ ! -e "$JOURNAL.race" ]; then',
	'  : >"$JOURNAL.race"',
	'  SHA="$RACE_SHA" RACE_SHA= GITHUB_OUTPUT= bash "$RACE_SCRIPT" >&2 || exit 1',
	'fi',
	'printf "docker %s\\n" "$*" >>"$JOURNAL"',
	'case "$*" in',
	'*"imagetools create"*) if [ "${FAKE_DOCKER_FAIL:-}" = 1 ]; then exit 1; fi ;;',
	'esac',
	'if [ -n "${FAKE_DOCKER_FAIL_ON:-}" ]; then case "$*" in *"$FAKE_DOCKER_FAIL_ON"*) exit 1 ;; esac; fi',
].join('\n');

type Fixture = {
	root: string;
	work: string;
	script: string;
	bin: ReturnType<typeof fakeBin>;
	// Общий журнал docker и `git push` из скрипта: по нему виден порядок «теги до push».
	journal: string;
	// Строка `<old> <new> <ref>` на каждое обновление, которое origin получил push'ем.
	pushLog: string;
	output: string;
};

let fx: Fixture;

const lines = (path: string): string[] =>
	existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [];

function hook(body: string): void {
	const path = join(fx.root, 'origin.git', 'hooks', 'pre-receive');
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
}

function commit(message: string): string {
	git(fx.work, 'commit', '-q', '--allow-empty', '-m', message);
	return git(fx.work, 'rev-parse', 'HEAD').trim();
}

// Ставит ветку окружения в origin, не оставляя следа в журнале push.
function setBranch(sha: string): void {
	git(fx.work, 'push', '-q', '--force', 'origin', `${sha}:refs/heads/${BRANCH}`);
	rmSync(fx.pushLog, { force: true });
}

const branchHead = (branch: string = BRANCH): string =>
	git(
		join(fx.root, 'origin.git'),
		'for-each-ref',
		'--format=%(objectname)',
		`refs/heads/${branch}`,
	).trim();

function deploy(sha: string, env: Record<string, string> = {}, cwd: string = fx.work) {
	const r = runTool(
		'bash',
		[fx.script],
		cwd,
		testEnv({
			...fx.bin.env,
			JOURNAL: fx.journal,
			GITHUB_OUTPUT: fx.output,
			// пустое значение — «не задано»: переменные разработчика до скрипта не доходят
			REMOTE: '',
			SOURCE_TAG: '',
			PUSH_FLAGS: '',
			FAKE_DOCKER_FAIL: '',
			FAKE_DOCKER_FAIL_ON: '',
			RACE_SHA: '',
			RACE_SCRIPT: fx.script,
			ENVIRONMENT: 'staging',
			SHA: sha,
			IMAGES,
			...env,
		}),
	);
	return { code: r.status, out: r.stdout + r.stderr, ctx: r.ctx };
}

const promoted = (sha: string) => [
	`docker buildx imagetools create --tag ghcr.io/x/api:staging ghcr.io/x/api:${sha}`,
	`docker buildx imagetools create --tag ghcr.io/x/admin:staging ghcr.io/x/admin:${sha}`,
];

const pushed = (sha: string) => `git push origin ${sha}:refs/heads/${BRANCH}`;

const journal = () => lines(fx.journal);
const pushes = () => lines(fx.pushLog);
const action = () => readFileSync(fx.output, 'utf8');

describe('deploy-env.sh', () => {
	let restore = (): void => {};
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => {
		restore();
	});

	beforeEach(() => {
		const root = repoDir({ 'deploy-env.sh': canonFile('scripts/ci/deploy-env.sh') });
		git(root, 'init', '--bare', '-q', 'origin.git');
		git(root, 'clone', '-q', 'origin.git', 'work');
		const bin = fakeBin({
			docker: FAKE_DOCKER,
			// обёртка пишет в тот же журнал только `git push`
			git: `if [ "$1" = push ]; then printf 'git %s\\n' "$*" >>"$JOURNAL"; fi\nexec '${Bun.which('git')}' "$@"`,
		});
		fx = {
			root,
			work: join(root, 'work'),
			script: join(root, 'deploy-env.sh'),
			bin,
			journal: join(root, 'journal.log'),
			pushLog: join(root, 'pushes.log'),
			output: join(root, 'github-output'),
		};
		hook(`cat >>'${fx.pushLog}'`);
	});

	afterEach(() => {
		rmSync(fx.root, { recursive: true, force: true });
		rmSync(fx.bin.path, { recursive: true, force: true });
	});

	test(
		'первый деплой создаёт ветку окружения',
		() => {
			const c1 = commit('c1');
			const r = deploy(c1);
			expect(r.code, r.ctx).toBe(0);
			expect(branchHead()).toBe(c1);
			expect(journal()).toEqual([...promoted(c1), pushed(c1)]);
			expect(action()).toBe('action=deployed\n');
		},
		TIMEOUT,
	);

	test(
		'ветка идёт вперёд, теги двигаются до push',
		() => {
			const c1 = commit('c1');
			setBranch(c1);
			const c2 = commit('c2');
			const r = deploy(c2);
			expect(r.code, r.ctx).toBe(0);
			expect(branchHead()).toBe(c2);
			expect(journal()).toEqual([...promoted(c2), pushed(c2)]);
			expect(pushes()).toEqual([`${c1} ${c2} refs/heads/${BRANCH}`]);
			expect(action()).toBe('action=deployed\n');
		},
		TIMEOUT,
	);

	test(
		'повторный запуск выкаченного коммита переставляет теги и ничего не пушит',
		() => {
			const c1 = commit('c1');
			setBranch(c1);
			const r = deploy(c1);
			expect(r.code, r.ctx).toBe(0);
			expect(journal()).toEqual(promoted(c1));
			expect(pushes()).toEqual([]);
			expect(action()).toBe('action=already-deployed\n');
		},
		TIMEOUT,
	);

	test(
		'старый запуск не трогает более новое окружение',
		() => {
			const c1 = commit('c1');
			const c2 = commit('c2');
			setBranch(c2);
			const r = deploy(c1);
			expect(r.code, r.ctx).toBe(0);
			expect(branchHead()).toBe(c2);
			expect(journal()).toEqual([]);
			expect(pushes()).toEqual([]);
			expect(action()).toBe('action=superseded\n');
		},
		TIMEOUT,
	);

	test(
		'новая вершина окружения, которой нет в клоне, — superseded',
		() => {
			const c1 = commit('c1');
			setBranch(c1);
			git(fx.root, 'clone', '-q', '--branch', BRANCH, 'origin.git', 'other');
			const other = join(fx.root, 'other');
			git(other, 'commit', '-q', '--allow-empty', '-m', 'newer');
			git(other, 'push', '-q', 'origin', BRANCH);
			const newer = git(other, 'rev-parse', 'HEAD').trim();
			const r = deploy(c1);
			expect(r.code, r.ctx).toBe(0);
			expect(branchHead()).toBe(newer);
			expect(journal()).toEqual([]);
			expect(action()).toBe('action=superseded\n');
		},
		TIMEOUT,
	);

	// Почему запуски одного окружения идут по очереди: скрипт не атомарен.
	test.each([
		['ветка позади старого: старый падает на push', false],
		['ветка уже на старом: старый зелёный, гонку ничто не показывает', true],
	])(
		'новый запуск между чтением ветки и тегами старого — ветка новая, теги старые (%s)',
		(_name, deployed) => {
			const c0 = commit('c0');
			setBranch(c0);
			const c1 = commit('c1');
			if (deployed) setBranch(c1);
			const c2 = commit('c2');
			const r = deploy(c1, { RACE_SHA: c2 });
			expect(r.code === 0, r.ctx).toBe(deployed);
			expect(branchHead()).toBe(c2);
			expect(journal()).toEqual([
				...promoted(c2),
				pushed(c2),
				...promoted(c1),
				...(deployed ? [] : [pushed(c1)]),
			]);
			expect(lines(fx.output)).toEqual(deployed ? ['action=already-deployed'] : []);
		},
		TIMEOUT,
	);

	test(
		'история ветки разошлась — отказ',
		() => {
			const c1 = commit('c1');
			git(fx.work, 'checkout', '-q', '--orphan', 'side');
			const side = commit('unrelated');
			git(fx.work, 'checkout', '-q', 'main');
			setBranch(side);
			const r = deploy(c1);
			expect(r.code, r.ctx).toBe(1);
			expect(r.out).toContain('diverged');
			expect(branchHead()).toBe(side);
			expect(journal()).toEqual([]);
		},
		TIMEOUT,
	);

	test(
		'образ не продвинулся — push нет',
		() => {
			const c1 = commit('c1');
			setBranch(c1);
			const c2 = commit('c2');
			const r = deploy(c2, { FAKE_DOCKER_FAIL: '1' });
			expect(r.code, r.ctx).not.toBe(0);
			expect(branchHead()).toBe(c1);
			expect(journal()).toEqual(promoted(c2).slice(0, 1));
			expect(pushes()).toEqual([]);
		},
		TIMEOUT,
	);

	test(
		'не продвинулся второй образ — тег первого уже передвинут, ветка на месте',
		() => {
			const c1 = commit('c1');
			setBranch(c1);
			const c2 = commit('c2');
			const r = deploy(c2, { FAKE_DOCKER_FAIL_ON: '/admin:' });
			expect(r.code, r.ctx).not.toBe(0);
			expect(branchHead()).toBe(c1);
			// первый вызов прошёл, второй упал, и push за ними не пошёл
			expect(journal()).toEqual(promoted(c2));
			expect(pushes()).toEqual([]);
		},
		TIMEOUT,
	);

	test(
		'клон без истории, ветка на коммит позади — тот же отказ «разошлась»; с историей деплой идёт',
		() => {
			const c1 = commit('c1');
			setBranch(c1);
			const c2 = commit('c2');
			git(fx.work, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
			// file:// — иначе клон по пути игнорирует --depth
			git(
				fx.root,
				'clone',
				'-q',
				'--depth',
				'1',
				'--branch',
				'main',
				`file://${fx.root}/origin.git`,
				'shallow',
			);
			const shallow = join(fx.root, 'shallow');
			const r = deploy(c2, {}, shallow);
			expect(r.code, r.ctx).toBe(1);
			expect(r.out).toContain('diverged');
			expect(branchHead()).toBe(c1);
			expect(journal()).toEqual([]);

			git(shallow, 'fetch', '-q', '--unshallow');
			const full = deploy(c2, {}, shallow);
			expect(full.code, full.ctx).toBe(0);
			expect(branchHead()).toBe(c2);
		},
		TIMEOUT,
	);

	test(
		'origin отклонил push — деплой падает',
		() => {
			const c1 = commit('c1');
			setBranch(c1);
			const c2 = commit('c2');
			hook('echo "rejected by the test hook" >&2\nexit 1');
			const r = deploy(c2);
			expect(r.code, r.ctx).toBe(1);
			expect(r.out).toContain('rejected by the test hook');
			expect(branchHead()).toBe(c1);
		},
		TIMEOUT,
	);

	test(
		'SOURCE_TAG — тег-источник, PUSH_FLAGS уходят в git push',
		() => {
			const c1 = commit('c1');
			const r = deploy(c1, {
				IMAGES: 'ghcr.io/x/core:latest',
				ENVIRONMENT: 'production',
				SOURCE_TAG: 'sha-abc1234',
				PUSH_FLAGS: '--no-verify',
			});
			expect(r.code, r.ctx).toBe(0);
			expect(journal()).toEqual([
				'docker buildx imagetools create --tag ghcr.io/x/core:latest ghcr.io/x/core:sha-abc1234',
				`git push --no-verify origin ${c1}:refs/heads/env/production`,
			]);
			expect(branchHead('env/production')).toBe(c1);
		},
		TIMEOUT,
	);

	test(
		'origin не читается — отказ',
		() => {
			const c1 = commit('c1');
			const r = deploy(c1, { REMOTE: join(fx.root, 'no-such-remote') });
			expect(r.code, r.ctx).toBe(1);
			expect(r.out).toContain('cannot read env/staging');
			expect(journal()).toEqual([]);
		},
		TIMEOUT,
	);

	test.each([
		['неизвестное окружение', { ENVIRONMENT: 'prod' }, 'ENVIRONMENT must be production or staging'],
		['короткий sha', { SHA: 'abc1234' }, 'SHA must be a full 40-character sha'],
		['образ без тега', { IMAGES: 'ghcr.io/x/api' }, "IMAGES entry 'ghcr.io/x/api'"],
		['пустой IMAGES', { IMAGES: '' }, 'missing env IMAGES'],
	])(
		'плохой вход (%s) — код 2',
		(_name, env, message) => {
			const c1 = commit('c1');
			const r = deploy(c1, env);
			expect(r.code, r.ctx).toBe(2);
			expect(r.out).toContain(message);
			expect(journal()).toEqual([]);
		},
		TIMEOUT,
	);

	test(
		'скрипт чист под закреплённым shellcheck',
		() => {
			const r = runTool(protoBin('shellcheck'), [fx.script], fx.root, testEnv());
			expect(r.status, r.ctx).toBe(0);
			expect(r.stdout).toBe('');
		},
		TIMEOUT,
	);
});
