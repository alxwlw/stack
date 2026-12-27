// Архивы пакетов канона: npm не правит их манифесты, и в них только то, что уезжает (почему проверяется именно
// это — tests/publish-manifest.test.ts в репозитории движка).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { releasePackages } from '@alxwlw/stack-engine/internal/release.ts';
import { isTest, isTestkit, packedPaths } from '@alxwlw/stack-engine/internal/testkit-pack.ts';
import { expect, test } from 'bun:test';

const ROOT = join(import.meta.dir, '..', '..', '..');

// Derived, not listed (DP-027): every package of this repository but the two of the product, which tests/ gate.
const PRODUCT_DIRS = ['engine', 'repo-rules'];
const packages = releasePackages(ROOT).filter((p) => !PRODUCT_DIRS.includes(p.dir));
const packageDir = (name: string): string => join(ROOT, 'packages', name);

test('the manifest gate finds the workspace packages', () => {
	expect(packages.length).toBeGreaterThan(0);
});

for (const pkg of packages) {
	test(`npm не правит манифест ${pkg.name} при публикации`, () => {
		const res = spawnSync('npm', ['publish', '--dry-run', '--provenance=false'], {
			cwd: join(ROOT, 'packages', pkg.dir),
			encoding: 'utf8',
		});
		const out = `${res.stdout}${res.stderr}`;
		// `--dry-run` всё равно ходит в реестр, поэтому после релиза он отвечает «нельзя
		// опубликовать поверх уже опубликованной версии». Это ожидаемое состояние всех версий
		// между релизами, а не дефект манифеста: терпим ровно эту ошибку и никакую другую.
		const alreadyPublished = out.includes('cannot publish over the previously published');
		if (!alreadyPublished) expect(res.status).toBe(0);

		const corrections = out
			.split('\n')
			.filter((l) => l.includes('auto-corrected') || l.includes('was invalid and removed'));
		expect(corrections).toStrictEqual([]);
		// Таймаут 30 с: npm ходит в реестр, на CI-раннере это упирается в 5 с по умолчанию.
	}, 30_000);
}

test('в тарболл stack не попадают помощники тестов и сами тесты', () => {
	const paths = packedPaths(packageDir('stack'));
	// Положительный контроль: список непустой и содержит исходники.
	expect(paths).toContain('src/cli.mjs');
	expect(paths.filter(isTestkit)).toStrictEqual([]);
}, 30_000);

for (const pkg of packages) {
	test(`в тарболле ${pkg.name} нет файлов тестов`, () => {
		const paths = packedPaths(packageDir(pkg.dir));
		expect(paths).toContain('package.json');
		expect(paths.filter(isTest)).toStrictEqual([]);
	}, 30_000);
}

test('пакет канона: под src/ только вход, есть schema.json и канон', () => {
	const paths = packedPaths(packageDir('stack'));
	expect(paths.filter((p) => p.startsWith('src/'))).toStrictEqual(['src/cli.mjs']);
	for (const want of [
		'package.json',
		'LICENSE',
		'schema.json',
		'canon/settings.json',
		'canon/manifest.json',
		'canon/catalogs.json',
		'canon/bundles.json',
	]) {
		expect(paths).toContain(want);
	}
	const dir = join(ROOT, 'packages', 'stack');
	// Транспайлер не принимает shebang первой строкой: срезаем её.
	const cli = readFileSync(join(dir, 'src/cli.mjs'), 'utf8').replace(/^#!.*\n/, '');
	const imports = new Bun.Transpiler({ loader: 'ts' }).scanImports(cli).map((i) => i.path);
	expect(imports).toStrictEqual(['@alxwlw/stack-engine/start']);
	const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
		dependencies: Record<string, string>;
	};
	expect(Object.keys(manifest.dependencies)).toContain('@alxwlw/stack-engine');
}, 30_000);
