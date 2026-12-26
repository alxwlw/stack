// Модуль релиза: форма версии, lockstep-версия пакетов и проверка тега. Импортирует только `node:*` и
// registry.ts и npmrc.ts пакета (те сами — только `node:*`):
// job dispatch воркфлоу rollout идёт с `install: false` (docs/release.md, «Why the rollout job skips install»),
// а rollout.ts тянет отсюда stripTagPrefix.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { jobNpmrc } from '../packages/engine/src/npmrc.ts';
import {
	npmRegistryReader,
	type Registry,
	type WaitOptions,
	waitVisible,
} from '../packages/engine/src/registry.ts';

export const SEMVER_RE = /^\d+\.\d+\.\d+(-[\w.]+)?$/;

/**
 * `github.event.workflow_run.head_branch` для пуша тега — это ИМЯ ТЕГА (`v1.2.3`), не голая
 * версия. `sync.yml` зовёт `bunx @alxwlw/stack@${VERSION}` — необрезанный
 * префикс (`v1.2.3`) такой версии не находит, и каждый потребитель падает (см. docs/release.md,
 * «VERSION arrives with the tag prefix»). Валидирует результат и падает громко на
 * мусоре, а не молча шлёт его по всем потребителям.
 */
export function stripTagPrefix(tag: string): string {
	const version = tag.startsWith('v') ? tag.slice(1) : tag;
	if (!SEMVER_RE.test(version)) {
		throw new Error(`not a version tag: "${tag}"`);
	}
	return version;
}

export interface ReleasePackage {
	/** Имя каталога в `packages/`. */
	dir: string;
	name: string;
	version: string;
	/** `private !== true`: частные пакеты в реестр не уходят. */
	published: boolean;
}

/** Пакеты `packages/*` с `package.json`, по алфавиту: пакет, добавленный в `packages/`, входит в релиз сам. */
export function releasePackages(root: string): ReleasePackage[] {
	// Файл в packages/ отсеивает сам existsSync: `<файл>/package.json` не существует.
	return readdirSync(join(root, 'packages'))
		.filter((dir) => existsSync(join(root, 'packages', dir, 'package.json')))
		.sort()
		.map((dir) => {
			const data = JSON.parse(
				readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'),
			) as {
				name?: unknown;
				version?: unknown;
				private?: unknown;
			};
			return {
				dir,
				name: String(data.name),
				version: String(data.version),
				published: data.private !== true,
			};
		});
}

/** Порт реестра с публикацией: чтение — из пакета, `publish` — npm. В тестах — фейк. */
export interface Publisher extends Registry {
	publish(dir: string): Promise<void>;
}

export function npmRegistry(npm: string, root: string, timeoutMs = 30_000): Publisher {
	const reader = npmRegistryReader((name) => jobNpmrc(process.env).forPackage(name), timeoutMs);
	return {
		has: (name, version) => reader.has(name, version),
		served: (name, version) => reader.served(name, version),
		publish(dir) {
			const r = spawnSync('node', [npm, 'publish', '--provenance', '--access', 'public'], {
				cwd: join(root, 'packages', dir),
				stdio: 'inherit',
			});
			return r.status === 0
				? Promise.resolve()
				: Promise.reject(new Error(`npm publish ${dir} завершился кодом ${String(r.status)}`));
		},
	};
}

/** Публикует `published`-пакеты по порядку; уже лежащую в реестре версию пропускает (повторный запуск тега). */
export async function publishAll(
	pkgs: ReleasePackage[],
	registry: Publisher,
): Promise<{ published: string[]; skipped: string[] }> {
	const published: string[] = [];
	const skipped: string[] = [];
	for (const pkg of pkgs.filter((p) => p.published)) {
		if (await registry.has(pkg.name, pkg.version)) {
			console.log(`${pkg.name}@${pkg.version} is already in the registry — skipping`);
			skipped.push(pkg.name);
			continue;
		}
		await registry.publish(pkg.dir);
		published.push(pkg.name);
	}
	return { published, skipped };
}

/** Бюджет ожидания реестра после публикации; docs/release.md («60 attempts, 10 s apart») сверяется тестом. */
export const WAIT_BUDGET = { attempts: 60, intervalMs: 10_000 };

/** Ждёт, пока все `published`-пакеты появятся в реестре с версией релиза и tarball каждой версии начнёт отдаваться. */
export function waitPublished(
	pkgs: ReleasePackage[],
	version: string,
	registry: Registry,
	opts: WaitOptions,
): Promise<void> {
	const wanted = pkgs.filter((p) => p.published).map((p) => ({ name: p.name, version }));
	return waitVisible(wanted, registry, opts);
}

/** Поля манифеста, где пакет репозитория может зависеть от другого пакета репозитория. */
export const DEP_FIELDS = [
	'dependencies',
	'devDependencies',
	'peerDependencies',
	'optionalDependencies',
] as const;

/**
 * Проставляет одну lockstep-версию всем пакетам, каждой зависимости между ними (`DEP_FIELDS`:
 * pnpm при расхождении молча берёт пакет из реестра) и записям `@alxwlw/*`
 * в `canon/catalogs.json`. Фикстуры не трогает: в них только семя, каталоги приносит sync в тестах.
 */
export function setVersion(root: string, version: string): void {
	if (!SEMVER_RE.test(version)) {
		throw new Error(`version is not semver: "${version}"`);
	}
	const pkgs = releasePackages(root);
	const names = new Set(pkgs.map((p) => p.name));
	for (const { dir: pkg } of pkgs) {
		const path = join(root, 'packages', pkg, 'package.json');
		const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
		data.version = version;
		for (const field of DEP_FIELDS) {
			const deps = data[field] as Record<string, string> | undefined;
			if (!deps) continue;
			for (const name of Object.keys(deps)) if (names.has(name)) deps[name] = version;
		}
		writeFileSync(path, `${JSON.stringify(data, null, '\t')}\n`);
	}
	const catalogsPath = join(root, 'packages', 'stack', 'canon', 'catalogs.json');
	const catalogs = JSON.parse(readFileSync(catalogsPath, 'utf8')) as Record<
		string,
		Record<string, string>
	>;
	for (const entries of Object.values(catalogs)) {
		for (const name of Object.keys(entries)) {
			if (name.startsWith('@alxwlw/')) entries[name] = version;
		}
	}
	writeFileSync(catalogsPath, `${JSON.stringify(catalogs, null, '\t')}\n`);
}

/** Падает, если версия хоть одного пакета не равна версии тега. */
export function checkTag(root: string, tag: string): void {
	const expected = stripTagPrefix(tag);
	const versions = releasePackages(root).map((p) => [p.dir, p.version] as const);
	if (versions.some(([, v]) => v !== expected)) {
		throw new Error(
			`тег ${tag}; версии пакетов: ${versions.map(([d, v]) => `${d}=${v}`).join(', ')}`,
		);
	}
}

/** Общая lockstep-версия опубликуемых пакетов; расхождение или пустой набор — ошибка. */
function lockstepVersion(pkgs: ReleasePackage[]): string {
	const pub = pkgs.filter((p) => p.published);
	const versions = new Set(pub.map((p) => p.version));
	const [version] = versions;
	if (version === undefined || versions.size !== 1) {
		throw new Error(
			`версии пакетов расходятся: ${pub.map((p) => `${p.dir}=${p.version}`).join(', ')}`,
		);
	}
	return version;
}

if (import.meta.main) {
	const [command, arg = ''] = Bun.argv.slice(2);
	const usage =
		'usage: bun scripts/release.ts version <X.Y.Z> | sync-version | check-tag <tag> | publish';
	if (command === 'publish') {
		const npm = process.env.NPM;
		if (npm === undefined || npm === '') {
			console.error(`NPM (абсолютный путь к npm CLI) не задан\n${usage}`);
			process.exit(2);
		}
		try {
			const pkgs = releasePackages(process.cwd());
			const version = lockstepVersion(pkgs);
			const registry = npmRegistry(npm, process.cwd());
			await publishAll(pkgs, registry);
			await waitPublished(pkgs, version, registry, WAIT_BUDGET);
		} catch (e) {
			console.error(e instanceof Error ? e.message : String(e));
			process.exit(1);
		}
		process.exit(0);
	}
	if (command === 'sync-version') {
		// Шаг `release:version` после `changeset version`: тот пишет package.json, а про catalogs.json не знает.
		try {
			setVersion(process.cwd(), lockstepVersion(releasePackages(process.cwd())));
		} catch (e) {
			console.error(e instanceof Error ? e.message : String(e));
			process.exit(1);
		}
		process.exit(0);
	}
	if ((command !== 'version' && command !== 'check-tag') || arg === '') {
		console.error(usage);
		process.exit(2);
	}
	try {
		if (command === 'version') setVersion(process.cwd(), arg);
		else checkTag(process.cwd(), arg);
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		process.exit(1);
	}
}
