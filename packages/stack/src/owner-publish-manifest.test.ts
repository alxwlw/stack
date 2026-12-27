/**
 * npm normalises the manifest it sends to the registry, and it does so SILENTLY apart from one
 * warning line. A `bin` value written with a leading `./` is dropped entirely — the published
 * package then has no `stack` executable at all, breaking both the README quick start and the
 * `stack check` step of the reusable CI workflow. Caught for real on the first publish attempt
 * of 1.0.0; the warning text names the already-stripped value, not the leading `./` that causes
 * it, so it is easy to misread.
 *
 * This asserts on the general class, not on today's rule: any manifest npm feels the need to
 * auto-correct fails the suite before it can reach the registry.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize, relative } from 'node:path';

import { releasePackages } from '@alxwlw/stack-engine/internal/release.ts';
import { packedPaths } from '@alxwlw/stack-engine/internal/testkit-pack.ts';
import { expect, test } from 'bun:test';
import { parseAllDocuments } from 'yaml';

const ROOT = join(import.meta.dir, '..', '..', '..');

// Derived, not listed (DP-027): a package directory under packages/ joins this gate on its own.
const packages = releasePackages(ROOT);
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

test('repo-rules импортируется по имени пакета: main и run', async () => {
	const m = (await import('@alxwlw/repo-rules')) as Record<string, unknown>;
	expect(Object.keys(m).sort()).toStrictEqual(['main', 'run']);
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

test('markdownlint-cli2 — точная зависимость движка, раннер входит в публикуемые файлы', () => {
	const own = JSON.parse(readFileSync(join(ROOT, 'packages/engine/package.json'), 'utf8')) as {
		dependencies: Record<string, string>;
	};
	expect(own.dependencies['markdownlint-cli2']).toMatch(/^\d+\.\d+\.\d+$/);
	const res = spawnSync('npm', ['publish', '--dry-run', '--provenance=false'], {
		cwd: join(ROOT, 'packages', 'engine'),
		encoding: 'utf8',
	});
	const out = `${res.stdout}${res.stderr}`;
	expect(out).toContain('src/markdownlint-run.ts');
	expect(out).toContain('src/markdownlint-run.bunfig.toml');
}, 30_000);

const isTest = (p: string): boolean => p.endsWith('.test.ts');
const isTestkit = (p: string): boolean => /(^|\/)testkit[^/]*\.ts$/.test(p) && !isTest(p);

/**
 * Замыкание тарболла: каждый импорт `.ts`/`.mjs` файла из `files` либо относительный и тоже лежит в
 * `files`, либо назван в `deps` (или это `node:*`, `bun`, `bun:*`). Возвращает строки
 * `<файл>: <спецификатор>`, отсортированные.
 */
function closureMisses(
	files: readonly string[],
	read: (path: string) => string,
	deps: readonly string[],
): string[] {
	const inPack = new Set(files.map((f) => normalize(f)));
	const transpiler = new Bun.Transpiler({ loader: 'ts' });
	const misses: string[] = [];
	for (const file of files) {
		if (file.endsWith('.d.ts') || !(file.endsWith('.ts') || file.endsWith('.mjs'))) continue;
		// Транспайлер не читает строку запуска бинарника.
		for (const { path: spec } of transpiler.scanImports(read(file).replace(/^#!.*\n/, ''))) {
			if (spec.startsWith('.')) {
				if (!inPack.has(normalize(join(dirname(file), spec)))) misses.push(`${file}: ${spec}`);
				continue;
			}
			if (spec.startsWith('node:') || spec === 'bun' || spec.startsWith('bun:')) continue;
			const parts = spec.split('/');
			const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? spec);
			if (!deps.includes(name)) misses.push(`${file}: ${spec}`);
		}
	}
	return misses.sort();
}

/** Пакет из одного package.json во временном каталоге. */
function withPackage(manifest: object, run: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), 'packed-paths-'));
	try {
		writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test('packedPaths называет состав и не пакует: архива в каталоге пакета не остаётся', () => {
	withPackage({ name: 'probe', version: '1.0.0' }, (dir) => {
		expect(packedPaths(dir)).toStrictEqual(['package.json']);
		expect(readdirSync(dir)).toStrictEqual(['package.json']);
	});
}, 30_000);

test('packedPaths: отказ npm pack — ошибка, а не пустой список', () => {
	withPackage({}, (dir) => {
		expect(() => packedPaths(dir)).toThrow();
	});
}, 30_000);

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

// Типы входа из JavaScript в node_modules TypeScript не выводит: без объявления у канона с checkJs — TS7016.
test.each([
	['engine', './start', './src/start-exports.d.mts'],
	['repo-rules', '.', './src/main-exports.d.mts'],
])(
	'%s: вход %s объявляет типы файлом из тарболла',
	(dir, entry, types) => {
		const manifest = JSON.parse(
			readFileSync(join(ROOT, 'packages', dir, 'package.json'), 'utf8'),
		) as { exports: Record<string, { types?: string }> };
		expect(manifest.exports[entry]?.types).toBe(types);
		expect(packedPaths(packageDir(dir))).toContain(normalize(types));
	},
	30_000,
);

test('движок: в тарболле весь testkit с диска', () => {
	const onDisk = readdirSync(join(ROOT, 'packages', 'engine', 'src'))
		.map((f) => `src/${f}`)
		.filter(isTestkit)
		.toSorted();
	expect(onDisk).toContain('src/testkit-preload.ts');
	expect(packedPaths(packageDir('engine')).filter(isTestkit).toSorted()).toStrictEqual(onDisk);
}, 30_000);

test('движок: тарболл с входом, объявлением типов входа и раннером markdownlint', () => {
	const paths = packedPaths(packageDir('engine'));
	for (const want of [
		'package.json',
		'LICENSE',
		'src/main.ts',
		'src/start.mjs',
		'src/start-exports.d.mts',
		'src/markdownlint-run.ts',
		'src/markdownlint-run.bunfig.toml',
	]) {
		expect(paths).toContain(want);
	}
}, 30_000);

test('движок: каждый импорт тарболла ведёт в тарболл или в dependencies', () => {
	const dir = join(ROOT, 'packages', 'engine');
	const paths = packedPaths(packageDir('engine'));
	const deps = Object.keys(
		(
			JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
				dependencies: Record<string, string>;
			}
		).dependencies,
	);
	// template/ — не модули движка: import в нём с меткой вместо имени, его держит tests/template.test.ts.
	const own = paths.filter((p) => !p.startsWith('template/'));
	expect(own.filter((p) => p.endsWith('.ts')).length).toBeGreaterThan(50);
	expect(own).toContain('src/testkit.ts');
	const read = (p: string) => readFileSync(join(dir, p), 'utf8');
	expect(closureMisses(own, read, deps)).toStrictEqual([]);
	// Обратный контроль: динамический импорт из start.mjs фильтр видит.
	const withoutMain = own.filter((p) => p !== 'src/main.ts');
	expect(closureMisses(withoutMain, read, deps)).toContain('src/start.mjs: ./main.ts');
}, 30_000);

// npm сам выбрасывает из архива .gitignore и .npmrc и читает вложенные .npmignore и files: файл шаблона, которого там
// нет, `stack-engine create` не напишет.
test('движок: в тарболле каждый файл шаблона репозитория канона', () => {
	const root = join(ROOT, 'packages', 'engine', 'template');
	const files = readdirSync(root, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(join(ROOT, 'packages', 'engine'), join(e.parentPath, e.name)))
		.toSorted();
	expect(files.length).toBeGreaterThan(20);
	expect(
		packedPaths(packageDir('engine'))
			.filter((p) => p.startsWith('template/'))
			.toSorted(),
	).toStrictEqual(files);
}, 30_000);

test('closureMisses ловит файл вне тарболла и пакет вне dependencies', () => {
	const text =
		"import { b } from './b.ts'; import x from 'left-pad'; import { join } from 'node:path';";
	expect(closureMisses(['src/a.ts'], () => text, [])).toStrictEqual([
		'src/a.ts: ./b.ts',
		'src/a.ts: left-pad',
	]);
	expect(closureMisses(['src/a.ts', 'src/b.ts'], () => text, ['left-pad'])).toStrictEqual([]);
});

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
