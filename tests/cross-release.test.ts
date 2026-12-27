// Релиз этого репозитория командой движка: настоящие packages/, publish.yml, action canon-publish и docs/release.md.
// Здесь же всё, что держится, пока канон и движок выпускаются вместе: одна версия, ссылки workspace в lockfile и
// список профилей у сторожей движка.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parseAllDocuments } from 'yaml';

import {
	checkTag,
	DEP_FIELDS,
	releasePackages,
	setVersion,
	WAIT_BUDGET,
} from '../packages/engine/src/release.ts';
import { OWNER_PACKAGE, OWNER_SOURCE } from '../packages/stack/src/testkit-owner.ts';
import { PROFILES } from './testkit-profiles.ts';

const REPO_ROOT = join(import.meta.dir, '..');
const ROOT = REPO_ROOT;
const BIN = join(REPO_ROOT, 'packages', 'engine', 'src', 'author-bin.mjs');

// Копируем только то, что setVersion читает и пишет — не весь packages/ (там живут
// pnpm-симлинки на node_modules).
function fixtureRoot(): string {
	const root = mkdtempSync(join(tmpdir(), 'stack-ver-'));
	for (const { dir: pkg } of releasePackages(REPO_ROOT)) {
		mkdirSync(join(root, 'packages', pkg), { recursive: true });
		cpSync(
			join(REPO_ROOT, 'packages', pkg, 'package.json'),
			join(root, 'packages', pkg, 'package.json'),
		);
	}
	mkdirSync(join(root, 'packages', 'stack', 'canon'), { recursive: true });
	for (const file of ['catalogs.json', 'settings.json']) {
		cpSync(
			join(REPO_ROOT, 'packages', 'stack', 'canon', file),
			join(root, 'packages', 'stack', 'canon', file),
		);
	}
	return root;
}

const pkgVersion = (root: string, pkg: string): string =>
	(
		JSON.parse(readFileSync(join(root, 'packages', pkg, 'package.json'), 'utf8')) as {
			version: string;
		}
	).version;

describe('WAIT_BUDGET', () => {
	test('бюджет CLI совпадает с docs/release.md', () => {
		const docs = readFileSync(join(REPO_ROOT, 'docs/release.md'), 'utf8');
		const m = /the job waits \((\d+) attempts, (\d+) s apart\)/.exec(docs);
		expect(m).not.toBeNull();
		expect(WAIT_BUDGET).toEqual({
			attempts: Number(m?.[1]),
			intervalMs: Number(m?.[2]) * 1000,
		});
	});
});

describe('setVersion', () => {
	test('проставляет одну версию пакетам и каталогу канона', () => {
		const root = fixtureRoot();
		setVersion(root, '1.2.3');
		for (const { dir: pkg } of releasePackages(root)) {
			expect(pkgVersion(root, pkg)).toBe('1.2.3');
		}
		const catalogs = JSON.parse(
			readFileSync(join(root, 'packages/stack/canon/catalogs.json'), 'utf8'),
		) as Record<string, Record<string, string>>;
		expect(catalogs.dev?.['@alxwlw/stack']).toBe('1.2.3');
		expect(catalogs.dev?.['@alxwlw/oxlint-config']).toBe('1.2.3');
		expect(catalogs.dev?.['@alxwlw/tsconfig']).toBe('1.2.3');
	});

	test('двигает зависимости между пакетами репозитория, чужие не трогает', () => {
		const root = fixtureRoot();
		const path = join(root, 'packages/engine/package.json');
		const deps = () =>
			(JSON.parse(readFileSync(path, 'utf8')) as { dependencies: Record<string, string> })
				.dependencies;
		const before = deps();
		setVersion(root, '1.2.3');
		expect(deps()).toStrictEqual({ ...before, '@alxwlw/repo-rules': '1.2.3' });
		expect(Object.keys(deps())).toStrictEqual(Object.keys(before));
	});

	test('двигает зависимость между пакетами в каждом из DEP_FIELDS', () => {
		// Литерал, не DEP_FIELDS: иначе мутант в списке сузит и тест.
		const FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
		const root = fixtureRoot();
		const path = join(root, 'packages/oxlint-config/package.json');
		const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
		for (const field of FIELDS) {
			data[field] = {
				...(data[field] as object | undefined),
				'@alxwlw/stack': '0.0.1',
				other: '0.0.1',
			};
		}
		writeFileSync(path, JSON.stringify(data));
		setVersion(root, '1.2.3');
		const after = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Record<string, string>>;
		for (const field of FIELDS) {
			expect(after[field]).toMatchObject({ '@alxwlw/stack': '1.2.3', other: '0.0.1' });
		}
	});

	test('не трогает записи каталога, чужие @alxwlw/*', () => {
		const root = fixtureRoot();
		setVersion(root, '1.2.3');
		const catalogs = JSON.parse(
			readFileSync(join(root, 'packages/stack/canon/catalogs.json'), 'utf8'),
		) as Record<string, Record<string, string>>;
		// libs-каталог не несёт @alxwlw/* записей вообще — контроль, что цикл по группам не путает их.
		expect(catalogs.libs?.['@alxwlw/stack']).toBeUndefined();
		expect(catalogs.dev?.oxlint).not.toBe('1.2.3');
	});

	test('пять пакетов одной версией, зависимости между ними — той же', () => {
		const root = fixtureRoot();
		setVersion(root, '1.2.3');
		expect(releasePackages(root).map((p) => p.dir)).toStrictEqual([
			'engine',
			'oxlint-config',
			'repo-rules',
			'stack',
			'tsconfig',
		]);
		const deps = (pkg: string) =>
			(
				JSON.parse(readFileSync(join(root, 'packages', pkg, 'package.json'), 'utf8')) as {
					dependencies: Record<string, string>;
				}
			).dependencies;
		expect(deps('stack')['@alxwlw/repo-rules']).toBe('1.2.3');
		expect(deps('stack')['@alxwlw/stack-engine']).toBe('1.2.3');
		expect(deps('engine')['@alxwlw/repo-rules']).toBe('1.2.3');
	});

	test('отвергает версию не по semver, не трогая файлы', () => {
		const root = fixtureRoot();
		const before = readFileSync(join(root, 'packages/stack/package.json'), 'utf8');
		expect(() => setVersion(root, 'v1.2')).toThrow();
		expect(readFileSync(join(root, 'packages/stack/package.json'), 'utf8')).toBe(before);
	});
});

describe('порядок публикации', () => {
	test('пакет канона публикуется после всех пакетов, от которых зависит', () => {
		const pkgs = releasePackages(REPO_ROOT);
		const byName = new Map(pkgs.map((p) => [p.name, p]));
		const depsOf = (name: string): string[] => {
			const pkg = byName.get(name);
			if (pkg === undefined) return [];
			const data = JSON.parse(
				readFileSync(join(REPO_ROOT, 'packages', pkg.dir, 'package.json'), 'utf8'),
			) as { dependencies?: Record<string, string> };
			return Object.keys(data.dependencies ?? {}).filter((n) => byName.has(n));
		};
		// Достижимые из dependencies @alxwlw/stack пакеты workspace, через движок тоже.
		const reached = new Set<string>();
		const queue = depsOf('@alxwlw/stack');
		for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
			if (reached.has(n)) continue;
			reached.add(n);
			queue.push(...depsOf(n));
		}
		expect([...reached].sort()).toStrictEqual(['@alxwlw/repo-rules', '@alxwlw/stack-engine']);
		const order = pkgs.map((p) => p.name);
		for (const name of reached) {
			expect(order.indexOf(name)).toBeGreaterThanOrEqual(0);
			expect(order.indexOf(name)).toBeLessThan(order.indexOf('@alxwlw/stack'));
		}
	});
});

describe('checkTag', () => {
	test('версии совпали с тегом — не бросает', () => {
		const root = fixtureRoot();
		setVersion(root, '1.8.0');
		expect(() => checkTag(root, 'v1.8.0')).not.toThrow();
	});

	test('отставший пакет — ошибка с его именем и версиями всех пакетов', () => {
		const root = fixtureRoot();
		setVersion(root, '1.8.0');
		const path = join(root, 'packages/tsconfig/package.json');
		const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
		data.version = '1.7.0';
		writeFileSync(path, JSON.stringify(data));
		expect(() => checkTag(root, 'v1.8.0')).toThrow(
			'tag v1.8.0; package versions: engine=1.8.0, oxlint-config=1.8.0, repo-rules=1.8.0, stack=1.8.0, tsconfig=1.7.0',
		);
	});

	test('prerelease совпал с тегом — не бросает', () => {
		const root = fixtureRoot();
		setVersion(root, '1.8.0-rc.1');
		expect(() => checkTag(root, 'v1.8.0-rc.1')).not.toThrow();
	});

	test('плавающий тег v1 — ошибка', () => {
		const root = fixtureRoot();
		expect(() => checkTag(root, 'v1')).toThrow('not a version tag: "v1"');
	});
});

describe('CLI на дереве этого репозитория', () => {
	const run = (cwd: string, ...args: string[]) => Bun.spawnSync(['bun', BIN, ...args], { cwd });

	test('sync-version берёт версию манифестов и доводит до неё каталог канона', () => {
		// Так зовёт `release:version`: changeset version уже записал версию в package.json, о catalogs.json он не знает.
		const root = fixtureRoot();
		for (const { dir } of releasePackages(root)) {
			const path = join(root, 'packages', dir, 'package.json');
			const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
			writeFileSync(path, JSON.stringify({ ...data, version: '3.4.5' }));
		}
		const r = Bun.spawnSync(['bun', BIN, 'sync-version'], {
			cwd: root,
		});
		expect(r.stderr.toString()).toBe('');
		expect(r.exitCode).toBe(0);
		const catalogs = JSON.parse(
			readFileSync(join(root, 'packages/stack/canon/catalogs.json'), 'utf8'),
		) as Record<string, Record<string, string>>;
		expect(catalogs.dev?.['@alxwlw/stack']).toBe('3.4.5');
		expect(pkgVersion(root, 'stack')).toBe('3.4.5');
	});

	test('sync-version отказывает, когда версии пакетов расходятся', () => {
		const root = fixtureRoot();
		const path = join(root, 'packages/engine/package.json');
		const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
		writeFileSync(path, JSON.stringify({ ...data, version: '0.0.1' }));
		const r = Bun.spawnSync(['bun', BIN, 'sync-version'], {
			cwd: root,
		});
		expect(r.exitCode).toBe(1);
		expect(r.stderr.toString()).toContain('engine=0.0.1');
	});

	test('version пишет в дерево из cwd, а не в репозиторий', () => {
		const root = fixtureRoot();
		const r = Bun.spawnSync(['bun', BIN, 'version', '3.4.5'], {
			cwd: root,
		});
		expect(r.exitCode).toBe(0);
		expect(pkgVersion(root, 'tsconfig')).toBe('3.4.5');
		expect(pkgVersion(REPO_ROOT, 'tsconfig')).not.toBe('3.4.5');
	});

	test('check-tag с чужим тегом — код 1 и сообщение о версиях', () => {
		const r = run(REPO_ROOT, 'check-tag', 'v0.0.0-nope');
		expect(r.exitCode).toBe(1);
		expect(r.stderr.toString()).toContain('tag v0.0.0-nope; package versions: ');
	});

	test('check-tag с текущей версией — код 0', () => {
		const r = run(REPO_ROOT, 'check-tag', `v${pkgVersion(REPO_ROOT, 'stack')}`);
		expect(r.exitCode).toBe(0);
	});
});

describe('связность релиза', () => {
	const publish = readFileSync(join(REPO_ROOT, '.github/workflows/publish.yml'), 'utf8');

	test('все пакеты репозитория на одной версии', () => {
		const versions = releasePackages(REPO_ROOT).map((p) => p.version);
		expect(new Set(versions).size).toBe(1);
	});

	test('зависимости между пакетами репозитория — точная единая версия', () => {
		const pkgs = releasePackages(REPO_ROOT);
		const version = new Map(pkgs.map((p) => [p.name, p.version]));
		const found: string[] = [];
		for (const p of pkgs) {
			const manifest = JSON.parse(
				readFileSync(join(REPO_ROOT, 'packages', p.dir, 'package.json'), 'utf8'),
			) as Record<string, Record<string, string> | undefined>;
			for (const field of DEP_FIELDS) {
				for (const [name, spec] of Object.entries(manifest[field] ?? {})) {
					if (!version.has(name)) continue;
					found.push(`${p.name} ${field} ${name}`);
					expect(spec).toBe(version.get(name) as string);
				}
			}
		}
		expect(found).toStrictEqual([
			'@alxwlw/stack-engine dependencies @alxwlw/repo-rules',
			// Пресеты берут движок ради preload тестов (bunfig.toml).
			'@alxwlw/oxlint-config devDependencies @alxwlw/stack-engine',
			'@alxwlw/stack dependencies @alxwlw/repo-rules',
			'@alxwlw/stack dependencies @alxwlw/stack-engine',
			'@alxwlw/tsconfig devDependencies @alxwlw/stack-engine',
		]);
	});

	test('publish.yml публикует action canon-publish и не перечисляет пакеты', () => {
		const action = readFileSync(
			join(REPO_ROOT, '.github/actions/canon-publish/action.yml'),
			'utf8',
		);
		expect(publish).toContain('uses: ./.github/workflows/canon-publish.yml');
		expect(
			action.split('\n').filter((l) => l.trim() === 'run: bun "$ENGINE" publish'),
		).toHaveLength(1);
		for (const text of [publish, action]) {
			expect(text).not.toContain('for p in');
			expect(text).not.toContain('npm view');
			expect(text).not.toContain('"$NPM" view');
		}
	});

	test('тег проверяется в action canon-publish через stack-engine check-tag', () => {
		const action = readFileSync(
			join(REPO_ROOT, '.github/actions/canon-publish/action.yml'),
			'utf8',
		);
		expect(action).toContain('run: bun "$ENGINE" check-tag "$GITHUB_REF_NAME"');
	});
});

// Job dispatch воркфлоу rollout идёт с install: false (docs/release.md, «Why the rollout job skips install»).
test('rollout.ts тянет только node:* и release.ts движка', () => {
	const imports = new Bun.Transpiler({ loader: 'ts' })
		.scanImports(readFileSync(join(REPO_ROOT, 'packages', 'engine', 'src', 'rollout.ts'), 'utf8'))
		.map((i) => i.path)
		.filter((p) => !p.startsWith('node:'));
	expect(imports).toStrictEqual(['./release.ts']);
});

type Lock = {
	importers: Record<
		string,
		{ dependencies?: Record<string, { specifier: string; version: string }> }
	>;
};

// pnpm 12 пишет lockfile из двух документов: окружение (packageManager) и проект; нужен второй.
function readLock(): Lock | undefined {
	const docs = parseAllDocuments(readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8')).map(
		(d) => d.toJS() as Lock,
	);
	return docs.find((d) => d.importers['packages/stack'] !== undefined);
}

const manifestVersion = (dir: string): string =>
	(JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8')) as { version: string })
		.version;

test('lockfile связывает repo-rules из workspace, а не из реестра', () => {
	const own = JSON.parse(readFileSync(join(ROOT, 'packages/stack/package.json'), 'utf8')) as {
		version: string;
	};
	expect(
		readLock()?.importers['packages/stack']?.dependencies?.['@alxwlw/repo-rules'],
	).toStrictEqual({
		specifier: own.version,
		version: 'link:../repo-rules',
	});
});

test('pnpm-lock: движок связан ссылкой workspace у канона, repo-rules — у движка', () => {
	const lock = readLock();
	expect(lock?.importers['packages/stack']?.dependencies?.['@alxwlw/stack-engine']).toStrictEqual({
		specifier: manifestVersion('packages/stack'),
		version: 'link:../engine',
	});
	expect(lock?.importers['packages/engine']?.dependencies?.['@alxwlw/repo-rules']).toStrictEqual({
		specifier: manifestVersion('packages/engine'),
		version: 'link:../repo-rules',
	});
});

type Manifest = { version: string; dependencies?: Record<string, string> };

const read = (dir: string): Manifest =>
	JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;

const ENGINE = read(join(ROOT, 'packages', 'engine'));
const CANON = read(OWNER_PACKAGE);

test('движок и канон — одна версия, движок — прямая зависимость канона этой версией', () => {
	expect(ENGINE.version).toBe(CANON.version);
	expect(CANON.dependencies?.['@alxwlw/stack-engine']).toBe(CANON.version);
});

test('имена профилей владельца прочитаны из канона', () => {
	expect(OWNER_SOURCE.settings.profiles.length).toBeGreaterThan(0);
	expect(OWNER_SOURCE.settings.profiles).toContain('node');
});

test('список профилей у сторожей движка — профили канона', () => {
	expect(PROFILES).toStrictEqual([...OWNER_SOURCE.settings.profiles]);
});
