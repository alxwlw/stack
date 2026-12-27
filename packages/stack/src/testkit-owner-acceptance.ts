// Помощники приёмки ниже команды: initRepo, syncDir, checkDir, baselineDir на боевых adapter и
// guardRepos для репозиториев под git. Отдельно от testkit.ts: тот общий для всех тестов и упёрся в
// предел 800 строк; здесь только то, что берут тесты приёмки Guardrails, peers и команд.
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { assertKnownGroups } from '@alxwlw/stack-engine/internal/canon.ts';
import { checkRepo, syncRepo } from '@alxwlw/stack-engine/internal/check.ts';
import type { CommandPorts } from '@alxwlw/stack-engine/internal/command.ts';
import { type Profile, readStackConfig } from '@alxwlw/stack-engine/internal/config.ts';
import { spawnRunner } from '@alxwlw/stack-engine/internal/guardrails-port.ts';
import { initConfig } from '@alxwlw/stack-engine/internal/init.ts';
import { checkOutput, syncOutput } from '@alxwlw/stack-engine/internal/output.ts';
import {
	peersBaseline,
	type PeersBaselineMode,
} from '@alxwlw/stack-engine/internal/peers-baseline.ts';
import { pnpmPeers } from '@alxwlw/stack-engine/internal/peers-port.ts';
import { inProcessRepoRules } from '@alxwlw/stack-engine/internal/repo-rules-port.ts';
import type {
	GitHub,
	PublishOptions,
	SyncPrOptions,
} from '@alxwlw/stack-engine/internal/sync-pr.ts';
import {
	BARE,
	channels,
	git,
	gitRepo,
	protoBin,
	put,
	run,
	runStack,
	runSyncPr,
	served,
	testEnv,
} from '@alxwlw/stack-engine/internal/testkit.ts';
import { expect } from 'bun:test';

import { loadCanon, OWNER_CANON, OWNER_SOURCE } from './testkit-owner.ts';

// Приёмка ниже команды: те же функции, что зовёт обработчик, на боевых adapter. StackConfigError они
// не ловят — случаи с кодом 2 идут через runOwnerStack.

/** `stack init` в процессе: assertKnownGroups и initConfig; профиль по умолчанию — node. */
export function initRepo(dir: string, opts: { profile?: Profile; with?: string[] } = {}): void {
	const groups = opts.with ?? [];
	assertKnownGroups(groups, OWNER_SOURCE);
	initConfig(dir, OWNER_SOURCE, { profile: opts.profile ?? 'node', with: groups });
}

/** `stack sync` в процессе: syncRepo по конфигурации каталога и syncOutput. */
export function syncDir(dir: string): { out: string; err: string } {
	const cfg = readStackConfig(dir, OWNER_SOURCE.settings);
	return channels(syncOutput(syncRepo(dir, loadCanon(cfg), cfg.exceptions)));
}

/** `stack check` в процессе: checkRepo с pnpmPeers, inProcessRepoRules и spawnRunner(dir), затем
 *  checkOutput. env = testEnv(opts.env) идёт только в checkRepo: обход guardrails собирает из него
 *  окружение запусков. */
export function checkDir(
	dir: string,
	opts: { env?: Record<string, string>; base?: string } = {},
): { code: 0 | 1; out: string; err: string } {
	const env = testEnv(opts.env);
	const cfg = readStackConfig(dir, OWNER_SOURCE.settings);
	const { lines, code } = checkOutput(
		checkRepo(dir, loadCanon(cfg), cfg.exceptions, {
			ports: {
				peers: pnpmPeers(env),
				'repo-rules': inProcessRepoRules,
				guardrails: spawnRunner(dir),
			},
			env,
			base: opts.base,
		}),
		OWNER_SOURCE.settings.command,
	);
	return { code, ...channels(lines) };
}

/** `stack peers-baseline` в процессе на pnpmPeers(testEnv(env)). */
export function baselineDir(
	dir: string,
	mode: PeersBaselineMode,
	env?: Record<string, string>,
): { code: 0 | 1 | 2; out: string; err: string } {
	const cfg = readStackConfig(dir, OWNER_SOURCE.settings);
	const r = peersBaseline(dir, loadCanon(cfg), mode, pnpmPeers(testEnv(env)));
	return {
		code: r.code,
		out: r.out.map((l) => `${l}\n`).join(''),
		err: r.err.map((l) => `${l}\n`).join(''),
	};
}

// Один репозиторий приёмки: тело guardRepos().guardRepo; made копит каталоги для clean.
function guardRepo(
	made: string[],
	files: Record<string, string>,
	opts: { group?: boolean; profile?: Profile } = {},
): { dir: string; remote: string } {
	const profile = opts.profile ?? 'node';
	const repo = gitRepo(profile === 'node' ? { ...BARE, ...files } : files);
	made.push(repo.dir, repo.remote);
	initRepo(repo.dir, { profile, with: opts.group === false ? [] : ['guardrails'] });
	syncDir(repo.dir);
	git(repo.dir, 'add', '-A');
	git(repo.dir, 'commit', '-m', 'canon');
	git(repo.dir, 'push', 'origin', 'main');
	return repo;
}

/** Репозитории под git для приёмки групп правил. guardRepo: gitRepo из files (для профиля node — поверх
 *  BARE), initRepo с группой guardrails (group: false — без неё), syncDir, коммит `canon`, push в
 *  origin/main. clean удаляет все созданные каталоги: его зовёт afterAll файла. */
export function guardRepos(): {
	guardRepo(
		files: Record<string, string>,
		opts?: { group?: boolean; profile?: Profile },
	): { dir: string; remote: string };
	clean(): void;
} {
	const made: string[] = [];
	return {
		guardRepo: (files, opts) => guardRepo(made, files, opts),
		clean: () => {
			for (const d of made) rmSync(d, { recursive: true, force: true });
		},
	};
}

// Ожидаемые обращения к реестру канона владельца — из канона, а не литералом.
export const SERVED: string[] = served(OWNER_SOURCE);

/** `run` с текстами sync-PR канона владельца. */
export function publishOwner(opts: PublishOptions, github: GitHub) {
	return run(opts, github, OWNER_SOURCE.settings.syncPr);
}

/** `runSyncPr` на каноне владельца: source по умолчанию — OWNER_SOURCE. */
export function runOwnerSyncPr(
	dir: string,
	over: Partial<SyncPrOptions> = {},
	handlers: Parameters<typeof runSyncPr>[2] = {},
) {
	return runSyncPr(dir, { source: OWNER_SOURCE, ...over }, handlers);
}

/** `runStack` на каноне владельца: canon — OWNER_CANON. */
export function runOwnerStack(
	args: string[],
	dir: string,
	opts: { env?: Record<string, string>; ports?: Partial<CommandPorts> } = {},
) {
	return runStack(args, dir, { ...opts, canon: OWNER_CANON });
}

// Приёмку с диффом PR делят тесты канона и сверка cross-history: те, что гоняют шаг history из check.yml.
export const LOCAL = { GITHUB_ACTIONS: '', GITHUB_EVENT_NAME: '', GITHUB_BASE_REF: '' };
export const PR = {
	GITHUB_ACTIONS: 'true',
	GITHUB_EVENT_NAME: 'pull_request',
	GITHUB_BASE_REF: 'main',
};
export const PUSH = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_BASE_REF: '' };
export const NO_DRIFT = 'canon: no drift\n';
/** Таймаут приёмки на настоящих инструментах guardrails. */
export const GUARD_TIMEOUT = 60_000;

export const TWO_EXPECTS = 'expect(1).toBe(1);\nexpect(2).toBe(2);\n';
export const REMOVED_LINE =
	'repo-rules-violation: a.test.ts — removed-assertions: -1 / +0 assertions';

/** Репозиторий под git: init (с группой repo-rules или без), sync, по желанию baseline repo-rules; всё
 *  закоммичено и отправлено в origin/main. Пакета `@alxwlw/repo-rules` в манифестах нет. */
export function rulesRepo(
	files: Record<string, string>,
	opts: { group?: boolean; baseline?: boolean } = {},
): string {
	const { dir } = gitRepo({ ...BARE, ...files });
	initRepo(dir, { with: opts.group === false ? [] : ['repo-rules'] });
	syncDir(dir);
	git(dir, 'add', '-A');
	if (opts.baseline !== false) {
		expect(inProcessRepoRules(['-C', dir, 'baseline', '--init'], testEnv()).code).toBe(0);
		git(dir, 'add', '-A');
	}
	git(dir, 'commit', '-m', 'canon');
	git(dir, 'push', 'origin', 'main');
	return dir;
}

/** origin с PR: feature убирает одну проверку из тестового файла фикстуры, main после ответвления ушёл на коммит
 *  вперёд, merge-коммит лежит в refs/pull/1/merge, как у GitHub. Возвращает путь bare-remote. */
export function rulesPrOrigin(opts: { group?: boolean; baseline?: boolean } = {}): string {
	const dir = rulesRepo({ 'a.test.ts': TWO_EXPECTS }, opts);
	git(dir, 'checkout', '-b', 'feature');
	writeFileSync(join(dir, 'a.test.ts'), 'expect(1).toBe(1);\n');
	git(dir, 'commit', '-am', 'drop a check');
	git(dir, 'checkout', 'main');
	writeFileSync(join(dir, 'later.txt'), 'main moved on\n');
	git(dir, 'add', 'later.txt');
	git(dir, 'commit', '-m', 'main moves on');
	git(dir, 'push', 'origin', 'main');
	git(dir, 'checkout', '--detach', 'main');
	git(dir, 'merge', '--no-ff', 'feature', '-m', 'merge pr');
	git(dir, 'push', 'origin', 'HEAD:refs/pull/1/merge');
	const remote = git(dir, 'remote', 'get-url', 'origin').trim();
	git(remote, 'config', 'uploadpack.allowFilter', 'true');
	return remote;
}

// Секрет для gitleaks: 64 hex собираются во время выполнения; в имени нет слов key, secret, token
// (generic-api-key).
export const HEX = '0123456789abcdef'.repeat(4);
export const LINE = `ETH_PRIV=0x${HEX}\n`;
export const IGNORES = '*.local\n.worktrees/\n';
const RULE = 'eth-private-key-no-prefix';
const DESCRIPTION = 'Ethereum private key (32 bytes hex, with or without 0x prefix)';

/** Бинарники пинов для окружения check. */
export const gitleaksBins = (): Record<string, string> => ({
	ACTIONLINT_BIN: protoBin('actionlint'),
	SHELLCHECK_BIN: protoBin('shellcheck'),
	GITLEAKS_BIN: protoBin('gitleaks'),
	UV_BIN: protoBin('uv'),
});
export const violations = (err: string): string[] =>
	err.split('\n').filter((l) => l.startsWith('guardrails-violation: '));
/** Ни в одном канале нет значения секрета. */
export const noValue = (r: { out: string; err: string }): void => {
	for (const text of [r.out, r.err]) {
		expect(text).not.toContain(HEX);
		expect(text).not.toContain(HEX.slice(0, 16));
	}
};
export const finding = (path: string): string =>
	`guardrails-violation: ${path}:1 — gitleaks ${RULE}: ${DESCRIPTION}`;

/** Ветка feature добавляет секрет коммитом и удаляет следующим; main ушёл вперёд; merge-коммит в
 *  refs/pull/1/merge. Возвращает sha добавившего коммита и путь bare-remote. */
export function leakPrOrigin(guard: ReturnType<typeof guardRepos>['guardRepo']): {
	added: string;
	remote: string;
	dir: string;
} {
	const { dir, remote } = guard({ '.gitignore': IGNORES });
	git(dir, 'checkout', '-b', 'feature');
	put(dir, 'leak.ts', LINE);
	git(dir, 'add', 'leak.ts');
	git(dir, 'commit', '-m', 'add leak');
	const added = git(dir, 'rev-parse', 'HEAD').trim();
	git(dir, 'rm', '-q', 'leak.ts');
	git(dir, 'commit', '-m', 'remove leak');
	git(dir, 'checkout', 'main');
	put(dir, 'later.txt', 'main moved on\n');
	git(dir, 'add', 'later.txt');
	git(dir, 'commit', '-m', 'main moves on');
	git(dir, 'push', 'origin', 'main');
	git(dir, 'checkout', '--detach', 'main');
	git(dir, 'merge', '--no-ff', 'feature', '-m', 'merge pr');
	git(dir, 'push', 'origin', 'HEAD:refs/pull/1/merge');
	git(remote, 'config', 'uploadpack.allowFilter', 'true');
	return { added, remote, dir };
}
