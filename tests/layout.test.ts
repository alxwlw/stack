// Продукт не читает канон: канон владельца живёт в alxwlw/canon, и ни один файл tests/ и scripts/ не импортирует его
// и не называет путь в него, а в packages/ нет пакета канона. Пакеты продукта, в свою очередь, не импортируют tests/.
//
// Правила читают текст и импорты, не исполняя код. Не видны: путь, собранный из переменных без литерала каталога
// (`join(base, name)`, где base и name приходят снаружи); корень под именем без ROOT; glob от ROOT с общим шаблоном
// вроде `**/*`; чтение из запущенного процесса (git, bun, npm) и через чужой помощник; имя пакета канона, переданное
// не в packageDir; каталог литералом, отданный своему помощнику (`filesUnder('fixtures')`).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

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

// Пакет канона — пакет с каталогом canon/: так его читает и движок.
const canonPackages = (): string[] =>
	readdirSync(PACKAGES).filter((name) => existsSync(join(PACKAGES, name, 'canon')));

// Пакеты канона и его корневые каталоги. Имя пакета канона в тексте — не путь и разрешено.
const CANON_PATH =
	/packages\/(?:stack|oxlint-config|tsconfig)(?![\w-])|(['"`])packages\1\s*,\s*(['"`])(?:stack|oxlint-config|tsconfig)\2/g;
const CANON_IMPORT = /^@alxwlw\/(?:canon|stack|oxlint-config|tsconfig)(?:\/|$)/;
// Фикстуры канона: чтение, а не слово. Каталог renovate/ свой: в нём переадресации прежних адресов пресетов.
const CANON_DIR_READ =
	/\b(?:join|resolve)\(\s*(?:\w*ROOT\w*|import\.meta\.dir\s*,\s*(['"`])\.\.\1)\s*,\s*(['"`])fixtures(?:\2|\/)[^)]*\)|(['"`])(?:\.\.\/)*fixtures\/[^'"`\n]*\3/g;
// Имя пакета канона там, где ждут каталог пакета.
const CANON_PACKAGE_DIR = /\bpackageDir\(\s*(['"`])(?:stack|oxlint-config|tsconfig)\1\s*\)/g;

// Нарушения файла продукта: «import: <спецификатор>», затем «text: <совпадение>».
function productViolations(text: string): string[] {
	return [
		...specifiers(text)
			.filter((s) => CANON_IMPORT.test(s))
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

const productFiles = ['tests', 'scripts'].flatMap((dir) => sourcesUnder(join(ROOT, dir)));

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

test('канона в репозитории нет: ни у одного пакета нет каталога canon/', () => {
	expect(readdirSync(PACKAGES)).toContain('engine');
	expect(canonPackages()).toStrictEqual([]);
});

describe('продукт не читает канон', () => {
	test('файлы tests/ и scripts/ перечислены', () => {
		const names = productFiles.map((f) => relative(ROOT, f));
		expect(names).toContain('tests/layout.test.ts');
		expect(names).toContain('tests/testkit-calls.ts');
		expect(names).toContain('scripts/publish-guard.test.ts');
	});

	test('ни один файл tests/ и scripts/ не называет и не читает канон', () => {
		expect(dirty(productFiles, (f) => productViolations(read(f)))).toStrictEqual({});
	});

	test.each([
		[`join(ROOT, 'packages/${STACK}/canon')`, [`text: packages/${STACK}`]],
		[`join(ROOT, 'packages', '${STACK}')`, [`text: 'packages', '${STACK}'`]],
		[`// packages/${'ts' + 'config'}/base.json`, [`text: packages/${'ts' + 'config'}`]],
		[`import x from '@alxwlw/${STACK}';`, [`import: @alxwlw/${STACK}`]],
		[`import x from '@alxwlw/${'ca' + 'non'}';`, [`import: @alxwlw/${'ca' + 'non'}`]],
		[`join(ROOT, '${FIXTURES}', name)`, [`text: join(ROOT, '${FIXTURES}', name)`]],
		[
			`join(import.meta.dir, '..', '${FIXTURES}', 'node')`,
			[`text: join(import.meta.dir, '..', '${FIXTURES}', 'node')`],
		],
		[`read('${FIXTURES}/node/package.json')`, [`text: '${FIXTURES}/node/package.json'`]],
		[`packedPaths(packageDir('${STACK}'))`, [`text: packageDir('${STACK}')`]],
	])('правило ловит: %s', (sample, expected) => {
		expect(productViolations(sample)).toStrictEqual(expected);
	});

	test.each([
		"import { ROOT } from '../packages/engine/src/testkit.ts';",
		"import { run } from '@alxwlw/repo-rules';",
		"join(ROOT, 'packages', 'engine')",
		"'@alxwlw/canon'",
		"on: { push: { branches: ['renovate/**'] } }",
		"const BRANCH = 'renovate/dep-1.x';",
		"join(ROOT, '.github/workflows/renovate.yml')",
		'packages/stack-engine',
		"packedPaths(packageDir('engine'))",
		`readdirSync(join(ROOT, '${PRESETS}'))`,
		`read('${PRESETS}/automerge.json5')`,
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
