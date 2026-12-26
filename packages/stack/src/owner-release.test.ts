// Релиз этого репозитория командой движка: настоящие packages/, publish.yml и docs/release.md.
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import {
	checkTag,
	DEP_FIELDS,
	releasePackages,
	setVersion,
	WAIT_BUDGET,
} from '../../engine/src/release.ts';
import { runStep } from './testkit-owner-step.ts';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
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
			'@alxwlw/stack dependencies @alxwlw/repo-rules',
			'@alxwlw/stack dependencies @alxwlw/stack-engine',
		]);
	});

	// yaml — зависимость движка (packages/engine); из пакета канона он не виден.
	const { parse } = createRequire(join(REPO_ROOT, 'packages/engine/package.json'))('yaml') as {
		parse(text: string): {
			jobs: Record<string, { steps?: { run?: string; shell?: string }[] }>;
		};
	};
	const steps = parse(publish).jobs.publish?.steps ?? [];
	const runs = steps.map((st) => st.run ?? '');

	test('publish.yml публикует через stack-engine publish и не перечисляет пакеты', () => {
		// NPM в run-блоке — shell-переменная без export: без префикса CLI выйдет с кодом 2.
		const calls = runs
			.flatMap((r) => r.split('\n'))
			.filter((l) =>
				l.trim().startsWith('NPM="$NPM" bun packages/engine/src/author-bin.mjs publish'),
			);
		expect(calls).toHaveLength(1);
		const job = runs.join('\n');
		expect(job).not.toContain('for p in');
		expect(job).not.toContain('npm view');
		expect(job).not.toContain('"$NPM" view');
	});

	/**
	 * Шаг publish job с заглушками: `npm root -g` печатает каталог с файлом CLI npm, другие вызовы npm
	 * пишутся в installs; `node` на любой вызов печатает `version`; `bun` пишет аргументы в bun и выходит с 0.
	 */
	function runPublishStep(version: string): {
		status: number | null;
		out: string;
		installs: string[];
		bun: string[];
	} {
		const dir = mkdtempSync(join(tmpdir(), 'publish-step-'));
		const installsFile = join(dir, 'installs.log');
		const bunFile = join(dir, 'bun.log');
		mkdirSync(join(dir, 'g/npm/bin'), { recursive: true });
		writeFileSync(join(dir, 'g/npm/bin/npm-cli.js'), '');
		const stubs: Record<string, string> = {
			npm: `if [ "$1" = root ]; then echo '${join(dir, 'g')}'; else echo "$*" >> '${installsFile}'; fi`,
			node: `echo '${version}'`,
			bun: `echo "$*" >> '${bunFile}'`,
		};
		for (const [name, body] of Object.entries(stubs)) {
			writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
			chmodSync(join(dir, name), 0o755);
		}
		const step = steps.find((s) =>
			s.run?.includes('bun packages/engine/src/author-bin.mjs publish'),
		);
		const res = runStep(step, {
			env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
		});
		const lines = (f: string): string[] =>
			existsSync(f) ? readFileSync(f, 'utf8').split('\n').slice(0, -1) : [];
		const installs = lines(installsFile);
		const bun = lines(bunFile);
		rmSync(dir, { recursive: true, force: true });
		return { status: res.status, out: res.stdout + res.stderr, installs, bun };
	}

	// [вывод npm --version, код шага, фрагмент вывода]
	const npmVersions: [string, number, string][] = [
		['10.9.2', 1, 'npm 10.9.2 < 11.5.1'],
		['11.5.0', 1, 'npm 11.5.0 < 11.5.1'],
		['11.5.1', 0, 'npm 11.5.1 ok'],
		['11.10.0', 0, 'npm 11.10.0 ok'],
		['12.0.0', 0, 'npm 12.0.0 ok'],
		['abc', 1, 'npm --version вернул «abc» — не версия'],
		['v11.6.0', 1, 'npm --version вернул «v11.6.0» — не версия'],
		['', 1, 'npm --version вернул «» — не версия'],
		['12', 1, 'npm --version вернул «12» — не версия'],
	];

	test.each(npmVersions)(
		'шаг publish: npm «%s» — код %d, в выводе «%s»',
		(version, status, message) => {
			const r = runPublishStep(version);
			expect(r.status).toBe(status);
			expect(r.installs).toStrictEqual(['i -g npm@^11.5.1']);
			expect(r.out).toContain(message);
			if (status === 0) {
				expect(r.bun).toStrictEqual(['packages/engine/src/author-bin.mjs publish']);
			} else {
				expect(r.bun).toStrictEqual([]);
			}
		},
	);

	test('job selftest в publish.yml проверяет тег через stack-engine check-tag', () => {
		const selftest = /\n {2}selftest:\n([\s\S]*?)\n {2}publish:/.exec(publish)?.[1] ?? '';
		expect(selftest).toContain(
			'run: bun packages/engine/src/author-bin.mjs check-tag "$GITHUB_REF_NAME"',
		);
	});
});

// Job dispatch воркфлоу rollout идёт с install: false (docs/release.md, «Why the rollout job skips install»).
test('rollout.ts тянет только node:* и release.ts движка', () => {
	const imports = new Bun.Transpiler({ loader: 'ts' })
		.scanImports(readFileSync(join(REPO_ROOT, 'scripts', 'rollout.ts'), 'utf8'))
		.map((i) => i.path)
		.filter((p) => !p.startsWith('node:'));
	expect(imports).toStrictEqual(['../packages/engine/src/release.ts']);
});
