import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { stringify } from 'yaml';

import { type Canon, canonFor, type CanonSource } from './canon.ts';
import type { CanonPackage } from './canon-package.ts';
import type { SyncPrTexts } from './canon-settings.ts';
import { plan } from './check.ts';
import { type CommandPorts, type ExitCode, runCommand } from './command.ts';
import type { Drift } from './findings.ts';
import type { GuardrailRunner } from './guardrails-port.ts';
import type { GuardrailRun } from './guardrails-tool.ts';
import type { Line } from './output.ts';
import { ownPackages } from './own-packages.ts';
import type { PeersReader, PeersRun } from './peers.ts';
import { peersBaselineFile } from './peers.ts';
import type { Served } from './registry.ts';
import { loadRepo, type Read, RENOVATE_CONFIGS, type Repo, repoFromSnapshot } from './repo.ts';
import type { RepoRulesReader, RepoRulesRun } from './repo-rules.ts';
import type { GroupContext } from './rule-group.ts';
import {
	type GitHub,
	type NewPr,
	type OpenPr,
	publishChanges,
	type PublishOptions,
	type RunProcess,
	syncPr,
	type SyncPrOptions,
} from './sync-pr.ts';
import { TEST_SETTINGS, testSource } from './testkit-sources.ts';

// Приватный каталог под tmpdir процесса для теста, который кладёт `TMPDIR: dir` в окружение группы:
// перечисление временных каталогов видит только каталоги этого теста, а не соседние процессы на том же
// хосте (раннеры CI делят /tmp). Процесс не трогается; каталог удаляется.
export function withTmpRoot<T>(fn: (dir: string) => T): T {
	const dir = mkdtempSync(join(tmpdir(), 'stack-private-tmp-'));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Окружение для боевых adapter в тестах: окружение процесса без GITHUB_*, сверху — over. Читает
 *  окружение в момент вызова: звать в тесте или beforeAll (после isolateGitConfig), не на верхнем уровне. */
export function testEnv(over: Record<string, string> = {}): NodeJS.ProcessEnv {
	const base = Object.entries(process.env).filter(([key]) => !key.startsWith('GITHUB_'));
	return { ...Object.fromEntries(base), ...over };
}

/** Каталог с исполняемыми sh-скриптами и PATH, где он первый. */
export function fakeBin(scripts: Record<string, string>): { path: string; env: { PATH: string } } {
	const path = mkdtempSync(join(tmpdir(), 'stack-bin-'));
	for (const [name, body] of Object.entries(scripts)) {
		writeFileSync(join(path, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(path, name), 0o755);
	}
	return { path, env: { PATH: `${path}:${process.env.PATH ?? ''}` } };
}

// Корень репозитория стека: тесты запускают proto и moon из него.
export const ROOT = join(import.meta.dir, '..', '..', '..');

// Канон для тестов правил. Пины нарочно не равны реальным пинам канона: иначе константа,
// зашитая в правило, осталась бы незамеченной (engines-node в deps.ts, packageManager в package-manager.ts).
export function testCanon(over: Partial<Canon> = {}): Canon {
	return {
		settings: TEST_SETTINGS,
		files: [],
		catalogs: {},
		pins: { node: '25.4.1', pnpm: '10.99.0' },
		rules: [],
		ownPackages: ownPackages(
			over.catalogs?.dev,
			{ name: '@test/stack', version: '0.0.0' },
			(over.settings ?? TEST_SETTINGS).ownPackages,
		),
		...over,
	};
}

// Рукописный pnpm-lock.yaml для настоящего `pnpm peers check --lockfile-only`: вымышленный decl@1.0.0
// объявляет peer ^2.0.0, а стоит peer@1.0.0 — одна запись bad. Пакетов нет ни в одном реестре, и pnpm
// читает только лок, поэтому тест идёт офлайн.
export const UNMET_PEER_LOCK = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      decl:
        specifier: 1.0.0
        version: 1.0.0(peer@1.0.0)
      peer:
        specifier: 1.0.0
        version: 1.0.0

packages:

  decl@1.0.0:
    resolution: {integrity: sha512-AAAA}
    peerDependencies:
      peer: ^2.0.0

  peer@1.0.0:
    resolution: {integrity: sha512-BBBB}

snapshots:

  decl@1.0.0(peer@1.0.0):
    dependencies:
      peer: 1.0.0

  peer@1.0.0: {}
`;

// Пакет со ссылкой `catalog:<группа>` на каждую запись каталогов канона: запись без ссылки не нужна. Имя,
// которое в devDependencies уже занято ссылкой на другую группу, идёт в peerDependencies. Записей нет — нет и файла.
export function catalogRefsFiles({ catalogs }: Pick<Canon, 'catalogs'>): Record<string, string> {
	const devDependencies: Record<string, string> = {};
	const peerDependencies: Record<string, string> = {};
	for (const [group, entries] of Object.entries(catalogs)) {
		for (const name of Object.keys(entries)) {
			const section = Object.hasOwn(devDependencies, name) ? peerDependencies : devDependencies;
			section[name] = `catalog:${group}`;
		}
	}
	if (Object.keys(devDependencies).length === 0) return {};
	const pkg = { name: 'catalog-refs', devDependencies, peerDependencies };
	return { 'packages/catalog-refs/package.json': JSON.stringify(pkg) };
}

// Репозиторий, согласованный с каноном: файлы канона, pnpm-workspace.yaml с его каталогами,
// package.json с packageManager на пине, renovate.json5 с пресетом. Правила, которых тест не касается, молчат.
// Ссылки на записи каталогов лежат в отдельном пакете (catalogRefsFiles): тест, который заменяет корневой
// package.json, их не теряет.
// Если канон сам кладёт конфиг Renovate (любое из имён RENOVATE_CONFIGS), своего не добавляется:
// у репозитория один конфиг, и содержимое берётся из канона.
export function canonRepoFiles(canon: Canon): Map<string, string> {
	const files = new Map<string, string>();
	for (const f of canon.files) files.set(f.dest, f.content);
	for (const [path, text] of Object.entries(catalogRefsFiles(canon))) files.set(path, text);
	// Правило release-age включено — ключ уже стоит на значении канона; выключено — ключа нет.
	const minutes = canon.settings.rules['release-age']?.minutes;
	files.set(
		'pnpm-workspace.yaml',
		stringify({
			packages: ['packages/*'],
			catalogs: canon.catalogs,
			...(minutes === undefined ? {} : { minimumReleaseAge: minutes }),
			// Ключ задан — свои пакеты канона уже в списке исключений, если правило записей включено.
			...(minutes !== undefined && canon.settings.rules['release-age-exclude'] !== undefined
				? { minimumReleaseAgeExclude: canon.ownPackages.map((p) => `${p.name}@${p.version}`) }
				: {}),
		}),
	);
	files.set(
		'package.json',
		JSON.stringify({ name: 'repo', packageManager: `pnpm@${canon.pins.pnpm}` }),
	);
	// Правило выключено у канона — конфиг Renovate не пишется: проверять нечего.
	const preset = canon.settings.rules['renovate-preset']?.preset;
	if (preset !== undefined && !canon.files.some((f) => RENOVATE_CONFIGS.includes(f.dest))) {
		files.set('renovate.json5', `{ extends: ['${preset}'] }\n`);
	}
	return files;
}

// Ошибка чтения, как её отдаёт fs: сообщение `<код>: <текст>`, поле code.
export function ioError(code: string, message: string): Error {
	return Object.assign(new Error(`${code}: ${message}`), { code });
}

// canonRepoFiles + правки теста: строка — текст файла, Read кладётся как есть, null удаляет файл.
export function testRepo(canon: Canon, over: Record<string, string | Read | null> = {}): Repo {
	const snapshot = new Map<string, Read>();
	for (const [path, text] of canonRepoFiles(canon)) snapshot.set(path, { text });
	for (const [path, value] of Object.entries(over)) {
		if (value === null) snapshot.delete(path);
		else snapshot.set(path, typeof value === 'string' ? { text: value } : value);
	}
	return repoFromSnapshot(snapshot, peersBaselineFile(canon.settings.command));
}

// Контекст группы правил для тестов: корень '/r', пустое окружение, база PR пропущена.
export function groupContext(repo: Repo, over: Partial<GroupContext> = {}): GroupContext {
	return {
		repoRoot: '/r',
		repo,
		env: {},
		prBase: { skipped: 'no --base outside GitHub Actions' },
		canon: testCanon(),
		...over,
	};
}

// Ответ repo-rules: код выхода и отчёт, сериализованный в stdout.
export const repoRulesRun = (code: number, report: unknown): RepoRulesRun => ({
	code,
	out: JSON.stringify(report),
	err: '',
});

// Порт pnpm: записывает каталог каждого вызова и отдаёт заданный запуск.
export function fakePeersReader(run: PeersRun): { read: PeersReader; calls: string[] } {
	const calls: string[] = [];
	return {
		read: (root) => {
			calls.push(root);
			return run;
		},
		calls,
	};
}

// Порт repo-rules: записывает argv и окружение каждого вызова, отвечает по очереди; лишний вызов бросает.
export function fakeRepoRulesReader(...runs: RepoRulesRun[]): {
	read: RepoRulesReader;
	calls: { argv: string[]; env: NodeJS.ProcessEnv }[];
} {
	const calls: { argv: string[]; env: NodeJS.ProcessEnv }[] = [];
	return {
		read: (argv, env) => {
			calls.push({ argv, env });
			const run = runs[calls.length - 1];
			if (run === undefined) throw new Error('лишний вызов порта repo-rules');
			return run;
		},
		calls,
	};
}

// Порт guardrails: ключ таблицы — «cmd argv…»; строка — готовый ответ или функция от cwd и окружения
// вызова. Журнал держит cwd и окружение каждого вызова; вызов вне таблицы пишется и бросает.
export type GuardrailRow =
	| GuardrailRun
	| ((cwd: string | undefined, env: NodeJS.ProcessEnv) => GuardrailRun);

export interface GuardrailCall {
	cmd: string;
	argv: string[];
	cwd: string | undefined;
	env: NodeJS.ProcessEnv;
}

export function fakeGuardrailRunner(table: Record<string, GuardrailRow>): {
	run: GuardrailRunner;
	calls: GuardrailCall[];
} {
	const calls: GuardrailCall[] = [];
	return {
		run: (cmd, argv, cwd, env) => {
			calls.push({ cmd, argv, cwd, env });
			const hit = table[[cmd, ...argv].join(' ')];
			if (hit === undefined) throw new Error(`unexpected call: ${cmd} ${argv.join(' ')}`);
			return typeof hit === 'function' ? hit(cwd, env) : hit;
		},
		calls,
	};
}

// Единственный сборщик каталога на диске: ключ — путь от корня, вложенные каталоги создаются.
export function repoDir(files: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), 'stack-repo-'));
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), content);
	}
	return dir;
}

// План дрейфа каталога на диске. Боевой код так не ходит: checkRepo и syncRepo читают репозиторий сами.
export function planRepo(repoRoot: string, canon: Canon): Drift[] {
	return plan(loadRepo(repoRoot, canon), canon);
}

// git без портов: тесты гоняют настоящий бинарь. stdout; ненулевой код — throw со stderr.
export function git(dir: string, ...args: string[]): string {
	const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
	return r.stdout;
}

// Запуск закреплённого бинаря. ctx — status, signal, stdout и stderr для второго аргумента expect.
export type ToolRun = { status: number | null; stdout: string; stderr: string; ctx: string };

export function runTool(
	bin: string,
	args: string[],
	cwd: string,
	env?: NodeJS.ProcessEnv,
): ToolRun {
	const r = spawnSync(bin, args, { cwd, encoding: 'utf8', env });
	if (r.error) throw new Error(`${bin}: не запустился: ${r.error.message}`);
	const ctx = `status=${r.status} signal=${r.signal}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`;
	return { status: r.status, stdout: r.stdout, stderr: r.stderr, ctx };
}

// Путь к бинарю из пина: последняя непустая строка stdout. В окружении агента proto печатает NDJSON,
// и путь лежит в поле message последней строки. Нет бинаря — тест падает с выводом proto, а не пропускается.
export function protoBin(tool: string): string {
	const r = spawnSync('proto', ['bin', tool], { cwd: ROOT, encoding: 'utf8' });
	if (r.error) throw new Error(`proto bin ${tool}: ${r.error.message}`);
	let last = r.stdout
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l !== '')
		.at(-1);
	if (last?.startsWith('{')) {
		try {
			const message: unknown = (JSON.parse(last) as { message?: unknown }).message;
			if (typeof message === 'string') last = message;
		} catch {
			// не JSON: остаётся как есть, existsSync ниже отклонит
		}
	}
	if (r.status !== 0 || !last || !existsSync(last)) {
		throw new Error(
			`proto bin ${tool}: нет бинаря (status=${r.status})\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`,
		);
	}
	return last;
}

// JSON из stdout; не разбирается — Error с текстом ошибки разбора и run.ctx.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- T задаёт тип разобранного JSON на стороне вызова
export function toolJson<T>(run: ToolRun): T {
	try {
		return JSON.parse(run.stdout) as T;
	} catch (e) {
		throw new Error(`stdout не JSON: ${e instanceof Error ? e.message : String(e)}\n${run.ctx}`, {
			cause: e,
		});
	}
}

// Конфигурация git на время файла тестов: у владельца глобально commit.gpgsign=true, в CI нет идентичности.
// Возвращает функцию, которая возвращает прежние значения.
export function isolateGitConfig(): () => void {
	const dir = mkdtempSync(join(tmpdir(), 'stack-gitconfig-'));
	const config = join(dir, 'gitconfig');
	writeFileSync(
		config,
		'[user]\n\tname = test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n',
	);
	const savedGlobal = process.env.GIT_CONFIG_GLOBAL;
	const savedNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
	process.env.GIT_CONFIG_GLOBAL = config;
	process.env.GIT_CONFIG_NOSYSTEM = '1';
	return () => {
		if (savedGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
		else process.env.GIT_CONFIG_GLOBAL = savedGlobal;
		if (savedNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
		else process.env.GIT_CONFIG_NOSYSTEM = savedNoSystem;
	};
}

// repoDir(files) под git: commit всех файлов на main и bare-remote origin с этим commit.
export function gitRepo(files: Record<string, string>): { dir: string; remote: string } {
	const dir = repoDir(files);
	const remote = mkdtempSync(join(tmpdir(), 'stack-remote-'));
	git(remote, 'init', '--bare');
	git(dir, 'init', '-b', 'main');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-m', 'base');
	git(dir, 'remote', 'add', 'origin', remote);
	git(dir, 'push', 'origin', 'main');
	return { dir, remote };
}

// Каталог, каким его оставляет actions/checkout в PR-джобе с fetch-depth 1: один коммит, HEAD — merge-коммит,
// origin/<база> нет.
export function shallowPrCheckout(remote: string): string {
	const work = mkdtempSync(join(tmpdir(), 'stack-pr-'));
	git(work, 'init', '-b', 'main');
	git(work, 'remote', 'add', 'origin', `file://${remote}`);
	git(
		work,
		'fetch',
		'--no-tags',
		'--depth=1',
		'origin',
		'+refs/pull/1/merge:refs/remotes/pull/1/merge',
	);
	git(work, 'checkout', '--force', 'refs/remotes/pull/1/merge');
	return work;
}

// Помощники тестов sync-pr: поддельный порт GitHub и запуск publishChanges.
export const PR_URL = 'https://github.com/acme/app/pull/1';

export function botPr(
	number: number,
	version: string,
	base = 'main',
	author = 'acme-bot[bot]',
): OpenPr {
	return {
		number,
		url: `https://github.com/acme/app/pull/${number}`,
		head: `stack/v${version}`,
		base,
		author,
	};
}

// open — изменяемый список открытых PR: createPr добавляет свой, closePr убирает закрытый.
export function fakeGitHub(
	over: Partial<GitHub> = {},
	initial: readonly OpenPr[] = [],
): {
	github: GitHub;
	calls: string[];
	created: NewPr[];
	closed: [number, string][];
	open: OpenPr[];
} {
	const calls: string[] = [];
	const created: NewPr[] = [];
	const closed: [number, string][] = [];
	const open: OpenPr[] = [...initial];
	const github: GitHub = {
		botUserId: () => {
			calls.push('botUserId');
			return Promise.resolve(42);
		},
		createPr: (pr) => {
			calls.push('createPr');
			created.push(pr);
			open.push({
				number: 100,
				url: PR_URL,
				head: pr.head,
				base: pr.base ?? '',
				author: 'acme-bot[bot]',
			});
			return Promise.resolve(PR_URL);
		},
		defaultBranch: () => {
			calls.push('defaultBranch');
			return Promise.resolve('main');
		},
		openPrs: () => {
			calls.push('openPrs');
			return Promise.resolve([...open]);
		},
		closePr: (number, comment) => {
			calls.push('closePr');
			closed.push([number, comment]);
			const i = open.findIndex((p) => p.number === number);
			if (i >= 0) open.splice(i, 1);
			return Promise.resolve();
		},
		...over,
	};
	return { github, calls, created, closed, open };
}

export function put(dir: string, path: string, content: string): void {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), content);
}

export async function run(
	opts: PublishOptions,
	github: GitHub,
	texts: SyncPrTexts = TEST_SETTINGS.syncPr,
): Promise<{ code: 0 | 1; out: string[]; err: string[] }> {
	const out: string[] = [];
	const err: string[] = [];
	const code = await publishChanges(opts, texts, github, (stream, line) =>
		(stream === 'out' ? out : err).push(line),
	);
	return { code, out, err };
}

export const opts = (dir: string, over: Partial<PublishOptions> = {}): PublishOptions => ({
	repoRoot: dir,
	version: '1.2.3',
	appSlug: 'acme-bot',
	command: TEST_SETTINGS.command,
	...over,
});

// Репозиторий до init: package.json с engines на реальном каноне и пустой workspace.
export const BARE = {
	'package.json': '{ "name": "r", "engines": { "node": ">=26.8.1" } }',
	'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
};

// Без добавки --repo: проводник и бинарник repo-rules получают аргументы как есть.
export async function spawnIn(cmd: string[], cwd: string) {
	const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, out, err };
}

export const HOOK = 'pnpm run stack:post-sync|VERSION=1.2.3';

export const NODE_PKG = JSON.stringify({ name: 'app', scripts: { 'stack:post-sync': 'true' } });

// Ожидаемые обращения к реестру — из канона источника, а не литералом: свои пакеты канона для его первого профиля.
export function served(source: CanonSource): string[] {
	return canonFor(source, {
		profile: source.settings.profiles[0] as string,
		with: [],
		exceptions: [],
	}).ownPackages.map((p) => `served ${p.name}@${p.version}`);
}

export async function runSyncPr(
	dir: string,
	over: Partial<SyncPrOptions> = {},
	handlers: {
		run?: (line: string) => number | undefined;
		served?: Served | ((name: string, version: string) => Served);
		github?: GitHub;
		peers?: PeersReader;
		repoRules?: RepoRulesReader;
	} = {},
) {
	const journal: string[] = [];
	const out: string[] = [];
	const err: string[] = [];
	const fake = fakeGitHub();
	const execute: RunProcess = (cmd, args, o) => {
		const line = `${cmd} ${args.join(' ')}`;
		journal.push(o.env?.VERSION ? `${line}|VERSION=${o.env.VERSION}` : line);
		return handlers.run?.(line) ?? 0;
	};
	const code = await syncPr(
		{
			repoRoot: dir,
			version: '1.2.3',
			appSlug: 'acme-bot',
			install: true,
			wait: { attempts: 2, intervalMs: 0 },
			source: testSource(),
			...over,
		},
		{
			run: execute,
			github: handlers.github ?? fake.github,
			registry: {
				has: (name, version) => {
					journal.push(`has ${name}@${version}`);
					return Promise.resolve(true);
				},
				served: (name, version) => {
					journal.push(`served ${name}@${version}`);
					const served = handlers.served ?? 'served';
					return Promise.resolve(typeof served === 'function' ? served(name, version) : served);
				},
			},
			print: (stream, line) => (stream === 'out' ? out : err).push(line),
			// Вызов порта pnpm виден в журнале; по умолчанию pnpm ничего не находит.
			peers: (root) => {
				journal.push('peers');
				return handlers.peers?.(root) ?? { status: 0, signal: null, stdout: '{}', stderr: '' };
			},
			// Вызов порта repo-rules виден в журнале; по умолчанию режим ничего не меняет.
			repoRules: (argv, env) => {
				journal.push(`repo-rules ${argv.join(' ')}`);
				return handlers.repoRules?.(argv, env) ?? { code: 0, out: '', err: '' };
			},
		},
	);
	return { code, journal, out, err, github: fake };
}

// Подставные порты функции команды. Печать копится в lines. journal: `peers <root>`,
// `repo-rules <argv через пробел>`, `guardrails <root>` (вызов фабрики), `github <root>` (вызов фабрики),
// `<cmd> <args>` и `<cmd> <args>|VERSION=<v>` (порт процессов), `served <name>@<version>` (реестр).
// По умолчанию: peers — { status: 0, signal: null, stdout: '{}', stderr: '' }; repo-rules —
// { code: 0, out: '', err: '' }; запуск инструмента Guardrails бросает; процесс — код 0; GitHub —
// fakeGitHub(); реестр — виден и отдаётся. over заменяет порт целиком.
export function fakeCommandPorts(over: Partial<CommandPorts> = {}): {
	ports: CommandPorts;
	lines: Line[];
	journal: string[];
	github: ReturnType<typeof fakeGitHub>;
} {
	const lines: Line[] = [];
	const journal: string[] = [];
	const github = fakeGitHub();
	const ports: CommandPorts = {
		print: (stream, text) => void lines.push({ stream, text }),
		peers: (root) => {
			journal.push(`peers ${root}`);
			return { status: 0, signal: null, stdout: '{}', stderr: '' };
		},
		repoRules: (argv) => {
			journal.push(`repo-rules ${argv.join(' ')}`);
			return { code: 0, out: '', err: '' };
		},
		guardrails: (root) => {
			journal.push(`guardrails ${root}`);
			return (cmd, argv) => {
				throw new Error(
					`запуск инструмента Guardrails без подставного порта: ${cmd} ${argv.join(' ')}`,
				);
			};
		},
		run: (cmd, args, o) => {
			const line = `${cmd} ${args.join(' ')}`;
			journal.push(o.env?.VERSION ? `${line}|VERSION=${o.env.VERSION}` : line);
			return 0;
		},
		github: (root) => {
			journal.push(`github ${root}`);
			return github.github;
		},
		registry: {
			has: () => Promise.resolve(true),
			served: (name, version) => {
				journal.push(`served ${name}@${version}`);
				return Promise.resolve('served');
			},
		},
		...over,
	};
	return { ports, lines, journal, github };
}

// Команда в процессе на подставных портах: dir — cwd, окружение — только opts.env. out и err — строки
// своего канала, каждая с переводом строки, как их увидел бы процесс.
export async function runStack(
	args: string[],
	dir: string,
	opts: { env?: Record<string, string>; ports?: Partial<CommandPorts>; canon: CanonPackage },
): Promise<{
	code: ExitCode;
	out: string;
	err: string;
	lines: Line[];
	journal: string[];
	github: ReturnType<typeof fakeGitHub>;
}> {
	const { ports, lines, journal, github } = fakeCommandPorts(opts.ports);
	const code = await runCommand(
		{ argv: args, env: opts.env ?? {}, cwd: dir, canon: opts.canon, engineVersion: '9.9.9' },
		ports,
	);
	return { code, ...channels(lines), lines, journal, github };
}

// Все буквы вне латиницы: команда печатает по-английски. Знаки (`—`, `→`, `…`) — не буквы.
export function nonLatin(text: string): string[] {
	return text.match(/(?!\p{Script=Latin})\p{L}/gu) ?? [];
}

// Строки одного канала подряд, каждая с переводом строки, как их увидел бы процесс.
export function channels(lines: readonly Line[]): { out: string; err: string } {
	const channel = (stream: Line['stream']) =>
		lines
			.filter((l) => l.stream === stream)
			.map((l) => `${l.text}\n`)
			.join('');
	return { out: channel('out'), err: channel('err') };
}
