// setVersion и checkTag на временном дереве из трёх пакетов: engine зависит от rules, пакет канона canon — от обоих.
// Команды stack-engine version и sync-version — процессом: им важны cwd и коды выхода. Версия в записи каталога,
// чужие записи того же scope и check-tag с кодами выхода — ещё и в author.test.ts.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { checkTag, setVersion } from './release.ts';
import { repoDir, ROOT } from './testkit.ts';

const BIN = join(ROOT, 'packages', 'engine', 'src', 'author-bin.mjs');
const PACKAGES = ['canon', 'engine', 'rules'];
const FILES = [
	...PACKAGES.map((dir) => `packages/${dir}/package.json`),
	'packages/canon/canon/settings.json',
	'packages/canon/canon/catalogs.json',
];

const json = (value: unknown): string => JSON.stringify(value);

function tree(): string {
	return repoDir({
		'packages/engine/package.json': json({
			name: '@acme/engine',
			version: '1.0.0',
			dependencies: { yaml: '^2.0.0', '@acme/rules': '0.9.0', zod: '3.0.0' },
		}),
		'packages/rules/package.json': json({ name: '@acme/rules', version: '1.0.0' }),
		'packages/canon/package.json': json({
			name: '@acme/canon',
			version: '1.0.0',
			dependencies: { '@acme/engine': '0.9.0', '@acme/rules': '0.9.0' },
		}),
		'packages/canon/canon/settings.json': json({ command: 'acme' }),
		'packages/canon/canon/catalogs.json': json({
			dev: { '@acme/canon': '1.0.0', '@acme/other': '1.0.0', oxlint: '1.5.0' },
			libs: { '@acme/rules': '1.0.0', zod: '3.0.0' },
		}),
	});
}

type Manifest = { version: string } & Record<string, Record<string, string> | undefined>;

const manifestPath = (root: string, dir: string): string =>
	join(root, 'packages', dir, 'package.json');
const manifest = (root: string, dir: string): Manifest =>
	JSON.parse(readFileSync(manifestPath(root, dir), 'utf8')) as Manifest;
const patch = (root: string, dir: string, fields: Record<string, unknown>): void =>
	writeFileSync(manifestPath(root, dir), json({ ...manifest(root, dir), ...fields }));
const catalogs = (root: string): unknown =>
	JSON.parse(readFileSync(join(root, 'packages/canon/canon/catalogs.json'), 'utf8'));
const contents = (root: string): string[] => FILES.map((f) => readFileSync(join(root, f), 'utf8'));
const versions = (root: string): string[] => PACKAGES.map((dir) => manifest(root, dir).version);

function thrown(fn: () => void): string {
	try {
		fn();
	} catch (e) {
		return (e as Error).message;
	}
	return 'не бросил';
}

describe('setVersion', () => {
	test('двигает зависимости между пакетами дерева, чужие не трогает', () => {
		const root = tree();
		setVersion(root, '1.2.3');
		const deps = manifest(root, 'engine').dependencies ?? {};
		expect(deps).toStrictEqual({ yaml: '^2.0.0', '@acme/rules': '1.2.3', zod: '3.0.0' });
		expect(Object.keys(deps)).toStrictEqual(['yaml', '@acme/rules', 'zod']);
		expect(catalogs(root)).toStrictEqual({
			dev: { '@acme/canon': '1.2.3', '@acme/other': '1.0.0', oxlint: '1.5.0' },
			libs: { '@acme/rules': '1.2.3', zod: '3.0.0' },
		});
	});

	test('двигает зависимость в каждом из DEP_FIELDS', () => {
		// Литерал, не DEP_FIELDS: иначе мутант в списке сузит и тест.
		const FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
		const root = tree();
		const spec = { '@acme/engine': '0.0.1', other: '0.0.1' };
		patch(root, 'rules', Object.fromEntries(FIELDS.map((field) => [field, spec])));
		setVersion(root, '1.2.3');
		for (const field of FIELDS) {
			expect({ field, deps: manifest(root, 'rules')[field] }).toStrictEqual({
				field,
				deps: { '@acme/engine': '1.2.3', other: '0.0.1' },
			});
		}
	});

	test('все пакеты одной версией, зависимости между ними — той же', () => {
		const root = tree();
		setVersion(root, '1.2.3');
		expect(versions(root)).toStrictEqual(['1.2.3', '1.2.3', '1.2.3']);
		expect(manifest(root, 'canon').dependencies).toStrictEqual({
			'@acme/engine': '1.2.3',
			'@acme/rules': '1.2.3',
		});
		expect(manifest(root, 'engine').dependencies?.['@acme/rules']).toBe('1.2.3');
	});

	test('отвергает версию не по semver, не трогая файлы', () => {
		const root = tree();
		const before = contents(root);
		expect(thrown(() => setVersion(root, 'v1.2'))).toBe('version is not semver: "v1.2"');
		expect(contents(root)).toStrictEqual(before);
	});
});

describe('checkTag', () => {
	const at = (version: string): string => {
		const root = tree();
		setVersion(root, version);
		return root;
	};

	test('отставший пакет — ошибка с его именем и версиями всех пакетов', () => {
		const root = at('1.8.0');
		patch(root, 'engine', { version: '1.7.0' });
		expect(thrown(() => checkTag(root, 'v1.8.0'))).toBe(
			'tag v1.8.0; package versions: canon=1.8.0, engine=1.7.0, rules=1.8.0',
		);
	});

	test('prerelease совпал с тегом — не бросает', () => {
		const root = at('1.8.0-rc.1');
		expect(thrown(() => checkTag(root, 'v1.8.0-rc.1'))).toBe('не бросил');
	});

	test('плавающий тег v1 — не тег версии', () => {
		const root = at('1.8.0');
		expect(thrown(() => checkTag(root, 'v1'))).toBe('not a version tag: "v1"');
	});
});

describe('команды на дереве из cwd', () => {
	const run = (cwd: string, ...args: string[]) => Bun.spawnSync(['bun', BIN, ...args], { cwd });

	test('sync-version отказывает, когда версии пакетов расходятся', () => {
		const root = tree();
		patch(root, 'engine', { version: '0.0.1' });
		const before = contents(root);
		const r = run(root, 'sync-version');
		expect(r.exitCode).toBe(1);
		expect(r.stderr.toString()).toContain('engine=0.0.1');
		expect(contents(root)).toStrictEqual(before);
	});

	test('version пишет в дерево из cwd, а не в репозиторий', () => {
		const root = tree();
		const own = join(ROOT, 'packages', 'engine', 'package.json');
		const before = readFileSync(own, 'utf8');
		expect(run(root, 'version', '3.4.5').exitCode).toBe(0);
		expect(versions(root)).toStrictEqual(['3.4.5', '3.4.5', '3.4.5']);
		expect(readFileSync(own, 'utf8')).toBe(before);
	});
});
