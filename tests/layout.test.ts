// Раскладка тестов по сторонам: канон (src/ пакета канона), продукт (tests/ и пакеты engine и repo-rules) и сверки
// между ними (tests/cross-*). Канон уедет в свой репозиторий, поэтому ни одна сторона не читает файлы другой; сверкам
// можно всё, они уедут или будут переписаны. Три правила — по одному `describe` ниже.
//
// Правила читают текст и импорты, не исполняя код. Не видны: путь, собранный из переменных без литерала каталога
// (`join(base, name)`, где base и name приходят снаружи); корень под именем без ROOT; glob от ROOT с общим шаблоном
// вроде `**/*`; чтение из запущенного процесса (git, bun, npm) и через чужой помощник; имя пакета другой стороны,
// переданное не в packageDir; каталог литералом, отданный своему помощнику (`filesUnder('docs')`). Последняя проверка на это — сборка двух деревьев по отдельности перед переездом.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

import { describe, expect, test } from 'bun:test';

const ROOT = join(import.meta.dir, '..');
const PACKAGES = join(ROOT, 'packages');

const sourcesUnder = (dir: string): string[] =>
	[...new Bun.Glob('**/*.{ts,mts,mjs}').scanSync(dir)]
		.filter((f) => !f.split('/').includes('node_modules'))
		.toSorted()
		.map((f) => join(dir, f));
const read = (path: string): string => readFileSync(path, 'utf8');

// Что файл импортирует. Транспайлер видит код, а не строки фикстур, но выбрасывает импорты типов: слово `type`
// перед этим снимается, и из `import type` остаётся обычный импорт. `import('…')` в позиции типа транспайлер
// выбрасывает без остатка: любой `import('…')` ищется ещё и по тексту, в фикстурах и комментариях тоже.
function specifiers(text: string): string[] {
	const source = text
		.replace(/^#!.*\n/, '')
		.replace(/^(import|export) type (?=[{*]|\w+\s*(?:,|from\b))/gm, '$1 ')
		.replace(
			/^((?:import|export)\s*\{)([^}]*)\}/gm,
			(_, head: string, names: string) =>
				`${head}${names.replace(/\btype\s+(?!as\b)(?=\w)/g, '')}}`,
		);
	const imported = new Bun.Transpiler({ loader: 'ts' }).scanImports(source).map((i) => i.path);
	const called = [...text.matchAll(/\bimport\(\s*(['"])([^'"\n]+)\1/g)].map((m) => m[2] ?? '');
	return [...new Set([...imported, ...called])].toSorted();
}

// Пакет канона — пакет с каталогом canon/: так его читает и движок. После переезда канона здесь не будет ни одного.
const canonPackages = readdirSync(PACKAGES)
	.map((name) => join(PACKAGES, name))
	.filter((dir) => existsSync(join(dir, 'canon')));

// Путь от корня репозитория или от самого файла. Путь от временного каталога фикстуры — не чтение репозитория.
const REPOSITORY_PATH =
	/\b(?:join|resolve)\(\s*(?:\w*ROOT\w*|import\.meta\.dir|OWNER_PACKAGE)\s*,((?:[^()]|\([^()]*\))*)\)/g;
// Чего нет в репозитории канона: workflow и actions, документы, пакеты продукта.
const PRODUCT_SEGMENT = /(['"`])(?:\.\.\/)*(?:\.github|docs|engine|repo-rules)(?:\1|\/)/;
const PRODUCT_PACKAGE = /(['"`])(?:\.\.\/)*packages\/(?:engine|repo-rules)\b[^'"`\n]*\1/g;
const PRODUCT_CONSTANT =
	/\bconst (\w+)(?:: string)? =\s*(['"`])(?:\.\.\/)*(?:\.github|docs)(?:\2|\/)/g;
// Обход от корня репозитория: шаблон glob сверяется так же, как аргументы join.
const REPOSITORY_SCAN =
	/new Bun\.Glob\(((?:[^()]|\([^()]*\))*)\)\s*\.scan(?:Sync)?\(\s*(?:\{\s*cwd:\s*)?\w*ROOT\w*\b[^)]*\)/g;
// Имя пакета продукта там, где ждут каталог пакета.
const PRODUCT_PACKAGE_DIR = /\bpackageDir\(\s*(['"`])(?:engine|repo-rules)\1\s*\)/g;
// Строка — путь к workflow, action или документу; нарушение, когда такой файл здесь есть и это не dest канона.
const PRODUCT_FILE = /(['"`])(?:\.\.\/)*((?:\.github|docs)\/[^'"`\n*$]+)\1/g;
const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile();

// Куда канон пишет файлы: эти пути он называет, а не читает.
const canonDests = canonPackages.flatMap((dir) =>
	(
		JSON.parse(read(join(dir, 'canon', 'manifest.json'))) as { files: { dest: string }[] }
	).files.map((f) => f.dest),
);

// Нарушения файла канона: «import: <спецификатор>», затем «path: <вызов или строка>».
function canonViolations(
	text: string,
	deps: readonly string[],
	dests: readonly string[],
): string[] {
	const allowed = (spec: string): boolean => {
		if (/^\.\/[^/]+$/.test(spec) || spec === 'bun:test') return true;
		if (spec.startsWith('@alxwlw/') || spec.startsWith('node:')) return true;
		const parts = spec.split('/');
		return deps.includes(spec.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? spec));
	};
	const constants = [...text.matchAll(PRODUCT_CONSTANT)].map((m) => m[1] ?? '');
	const reads = [...text.matchAll(REPOSITORY_PATH), ...text.matchAll(REPOSITORY_SCAN)].filter(
		(m) => {
			const args = m[1] ?? '';
			return (
				PRODUCT_SEGMENT.test(args) ||
				constants.some((c) => new RegExp(String.raw`\b${c}\b`).test(args))
			);
		},
	);
	return [
		...specifiers(text)
			.filter((s) => !allowed(s))
			.map((s) => `import: ${s}`),
		...reads.map((m) => `path: ${m[0]}`),
		...[...text.matchAll(PRODUCT_PACKAGE)].map((m) => `path: ${m[0]}`),
		...[...text.matchAll(PRODUCT_PACKAGE_DIR)].map((m) => `path: ${m[0]}`),
		...[...text.matchAll(PRODUCT_FILE)]
			.filter((m) => !dests.includes(m[2] ?? '') && isFile(join(ROOT, m[2] ?? '')))
			.map((m) => `path: ${m[0]}`),
	];
}

// Пакеты канона и его корневые каталоги. Имя пакета канона в тексте — не путь и разрешено.
const CANON_PATH =
	/packages\/(?:stack|oxlint-config|tsconfig)(?![\w-])|(['"`])packages\1\s*,\s*(['"`])(?:stack|oxlint-config|tsconfig)\2/g;
const CANON_IMPORT = /^@alxwlw\/(?:stack|oxlint-config|tsconfig)(?:\/|$)/;
// Пресеты Renovate и фикстуры: чтение, а не слово — `renovate/**` у веток и `renovate.yml` законны.
const CANON_DIR_READ =
	/\b(?:join|resolve)\(\s*(?:\w*ROOT\w*|import\.meta\.dir\s*,\s*(['"`])\.\.\1)\s*,\s*(['"`])(?:renovate|fixtures)(?:\2|\/)[^)]*\)|(['"`])(?:\.\.\/)*(?:renovate\/[\w.*-]+\.json5|fixtures\/[^'"`\n]*)\3/g;
// Имя пакета канона там, где ждут каталог пакета.
const CANON_PACKAGE_DIR = /\bpackageDir\(\s*(['"`])(?:stack|oxlint-config|tsconfig)\1\s*\)/g;

// Нарушения файла продукта: «import: <спецификатор>», затем «text: <совпадение>».
function productViolations(text: string): string[] {
	return [
		...specifiers(text)
			.filter((s) => CANON_IMPORT.test(s) || /(?:^|\/)cross-[^/]*$/.test(s))
			.map((s) => `import: ${s}`),
		...[...text.matchAll(CANON_PATH)].map((m) => `text: ${m[0]}`),
		...[...text.matchAll(CANON_DIR_READ)].map((m) => `text: ${m[0]}`),
		...[...text.matchAll(CANON_PACKAGE_DIR)].map((m) => `text: ${m[0]}`),
	];
}

// Импорты файла пакета продукта, ведущие в tests/: пакет публикуется без них.
function testsImports(file: string, text: string): string[] {
	const tests = join(ROOT, 'tests');
	return specifiers(text).filter(
		(s) => s.startsWith('.') && !relative(tests, resolve(dirname(file), s)).startsWith('..'),
	);
}

const testFiles = sourcesUnder(join(ROOT, 'tests'));
const crossFiles = testFiles.filter((f) => basename(f).startsWith('cross-'));
const productFiles = testFiles.filter((f) => !basename(f).startsWith('cross-'));

const dirty = (files: readonly string[], violations: (file: string) => string[]) =>
	Object.fromEntries(
		files
			.map((f) => [relative(ROOT, f), violations(f)] as const)
			.filter(([, found]) => found.length > 0),
	);

// Имена канона в образцах собраны из частей: этот файл сам подчиняется правилу продукта.
const STACK = 'st' + 'ack';
const FIXTURES = 'fix' + 'tures';
const PRESETS = 'reno' + 'vate';

describe('канон не выходит за свой пакет', () => {
	const sources = canonPackages.flatMap((dir) => {
		const manifest = JSON.parse(read(join(dir, 'package.json'))) as {
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
		};
		const deps = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
		return sourcesUnder(join(dir, 'src')).map((file) => ({ file, deps }));
	});

	// Пустой список прошёл бы проверку молча. Канон здесь ровно тогда, когда есть с чем его сверять.
	test('канон в репозитории — вместе со сверками cross-*, и его файлы перечислены', () => {
		expect(canonPackages.length > 0).toBe(crossFiles.length > 0);
		for (const dir of canonPackages) {
			expect(sources.map((s) => s.file)).toContain(join(dir, 'src', 'cli.mjs'));
		}
	});

	test('каждый файл src/ берёт только своё', () => {
		const deps = new Map(sources.map((s) => [s.file, s.deps]));
		expect(
			dirty([...deps.keys()], (f) => canonViolations(read(f), deps.get(f) ?? [], canonDests)),
		).toStrictEqual({});
	});

	test.each([
		[
			"import { x } from '../../../tests/testkit-calls.ts';",
			['import: ../../../tests/testkit-calls.ts'],
		],
		["import type { X } from '../../engine/src/x.ts';", ['import: ../../engine/src/x.ts']],
		["await import('left-pad')", ['import: left-pad']],
		[
			"readFileSync(join(ROOT, '.github/workflows/check.yml'))",
			["path: join(ROOT, '.github/workflows/check.yml')", "path: '.github/workflows/check.yml'"],
		],
		[
			"join(ROOT, '.github', 'workflows', name)",
			["path: join(ROOT, '.github', 'workflows', name)"],
		],
		[
			"join(import.meta.dir, '..', '..', '..', 'docs', 'release.md')",
			["path: join(import.meta.dir, '..', '..', '..', 'docs', 'release.md')"],
		],
		[
			"join(import.meta.dir, '..', '..', 'engine', 'src')",
			["path: join(import.meta.dir, '..', '..', 'engine', 'src')"],
		],
		[
			"const RENOVATE = '.github/workflows/renovate.yml';\njoin(ROOT, RENOVATE)",
			['path: join(ROOT, RENOVATE)', "path: '.github/workflows/renovate.yml'"],
		],
		["'packages/engine/src/main.ts'", ["path: 'packages/engine/src/main.ts'"]],
		[
			"join(ROOT, 'packages/repo-rules/package.json')",
			["path: 'packages/repo-rules/package.json'"],
		],
		["import { type X } from '../../engine/src/x.ts';", ['import: ../../engine/src/x.ts']],
		[
			"const WORKFLOWS = '.github/workflows/';\n[...new Bun.Glob(`${WORKFLOWS}*.{yml,yaml}`).scanSync({ cwd: ROOT })]",
			['path: new Bun.Glob(`${WORKFLOWS}*.{yml,yaml}`).scanSync({ cwd: ROOT })'],
		],
		[
			"new Bun.Glob('.github/workflows/*.yml').scanSync(ROOT)",
			["path: new Bun.Glob('.github/workflows/*.yml').scanSync(ROOT)"],
		],
		["type X = typeof import('../../engine/src/x.ts');", ['import: ../../engine/src/x.ts']],
		["let m: import('../../engine/src/x.ts').A;", ['import: ../../engine/src/x.ts']],
		["const D = '../../../docs';\njoin(import.meta.dir, D)", ['path: join(import.meta.dir, D)']],
		["packedPaths(packageDir('engine'))", ["path: packageDir('engine')"]],
		["['README.md', 'docs/release.md']", ["path: 'docs/release.md'"]],
		["['.github/workflows/gates.yml']", ["path: '.github/workflows/gates.yml'"]],
		[
			"join(import.meta.dir, '../../../docs/release.md')",
			[
				"path: join(import.meta.dir, '../../../docs/release.md')",
				"path: '../../../docs/release.md'",
			],
		],
	])('правило ловит: %s', (sample, expected) => {
		expect(canonViolations(sample, [], [])).toStrictEqual(expected);
	});

	test.each([
		"import { OWNER_SOURCE } from './testkit-owner.ts';",
		"import { ROOT } from '@alxwlw/stack-engine/internal/testkit.ts';",
		"import { join } from 'node:path';\nimport { test } from 'bun:test';",
		"import { parse } from 'yaml';",
		"'uses: alxwlw/stack/.github/workflows/check.yml@v1'",
		"const DEST = '.github/workflows/stack-check.yml';",
		"join(dir, '.github/dependabot.yml')",
		"'docs/superpowers/plans/**'",
		"const files = [\n\t'import { api } from \\'../api/index.ts\\';',\n];",
		`join(ROOT, 'packages', '${STACK}', 'canon')`,
		"const f = `\nimport { a } from 'left-pad';\n`;",
		"'.github/workflows/renovate.yml'",
		`packedPaths(packageDir('${STACK}'))`,
	])('правило пропускает: %s', (sample) => {
		expect(canonViolations(sample, ['yaml'], ['.github/workflows/renovate.yml'])).toStrictEqual([]);
	});
});

describe('продукт не читает канон', () => {
	test('файлы tests/ перечислены', () => {
		expect(productFiles.map((f) => basename(f))).toContain('layout.test.ts');
		expect(productFiles.map((f) => basename(f))).toContain('testkit-calls.ts');
	});

	test('ни один файл tests/, кроме cross-*, не называет и не читает канон', () => {
		expect(dirty(productFiles, (f) => productViolations(read(f)))).toStrictEqual({});
	});

	test.each([
		[`join(ROOT, 'packages/${STACK}/canon')`, [`text: packages/${STACK}`]],
		[`join(ROOT, 'packages', '${STACK}')`, [`text: 'packages', '${STACK}'`]],
		[`// packages/${'ts' + 'config'}/base.json`, [`text: packages/${'ts' + 'config'}`]],
		[`import x from '@alxwlw/${STACK}';`, [`import: @alxwlw/${STACK}`]],
		["import { a } from './cross-release.test.ts';", ['import: ./cross-release.test.ts']],
		[`join(ROOT, '${FIXTURES}', name)`, [`text: join(ROOT, '${FIXTURES}', name)`]],
		[
			`join(import.meta.dir, '..', '${PRESETS}', 'canon.json5')`,
			[`text: join(import.meta.dir, '..', '${PRESETS}', 'canon.json5')`],
		],
		[`read('${PRESETS}/automerge.json5')`, [`text: '${PRESETS}/automerge.json5'`]],
		[`packedPaths(packageDir('${STACK}'))`, [`text: packageDir('${STACK}')`]],
		[`new Bun.Glob('${PRESETS}/*.json5').scanSync({ cwd: ROOT })`, [`text: '${PRESETS}/*.json5'`]],
	])('правило ловит: %s', (sample, expected) => {
		expect(productViolations(sample)).toStrictEqual(expected);
	});

	test.each([
		"import { ROOT } from '../packages/engine/src/testkit.ts';",
		"import { run } from '@alxwlw/repo-rules';",
		"join(ROOT, 'packages', 'engine')",
		"'@alxwlw/stack'",
		"on: { push: { branches: ['renovate/**'] } }",
		"const BRANCH = 'renovate/dep-1.x';",
		"join(ROOT, '.github/workflows/renovate.yml')",
		'packages/stack-engine',
		"packedPaths(packageDir('engine'))",
	])('правило пропускает: %s', (sample) => {
		expect(productViolations(sample)).toStrictEqual([]);
	});
});

describe('пакеты продукта не импортируют tests/', () => {
	const files = ['engine', 'repo-rules'].flatMap((p) => sourcesUnder(join(PACKAGES, p, 'src')));

	test('файлы engine и repo-rules перечислены', () => {
		expect(files).toContain(join(PACKAGES, 'engine', 'src', 'main.ts'));
		expect(files).toContain(join(PACKAGES, 'repo-rules', 'src', 'main.mjs'));
	});

	test('ни один импорт не ведёт в tests/', () => {
		expect(dirty(files, (f) => testsImports(f, read(f)))).toStrictEqual({});
	});

	const from = join(PACKAGES, 'engine', 'src', 'x.ts');

	test.each(['../../../tests/testkit-calls.ts', '../../../tests'])('правило ловит: %s', (spec) => {
		expect(testsImports(from, `import { a } from '${spec}';`)).toStrictEqual([spec]);
	});

	test.each(['./testkit.ts', '../../repo-rules/src/main.mjs', 'node:test'])(
		'правило пропускает: %s',
		(spec) => {
			expect(testsImports(from, `import { a } from '${spec}';`)).toStrictEqual([]);
		},
	);
});
