// The product does not read the canon: the owner's canon lives in alxwlw/canon, and no file of tests/ or scripts/ imports it
// or names a path into it, and packages/ has no canon package. The product packages, in turn, do not import tests/.
//
// The rules read text and imports without executing code. Not seen: a path assembled from variables without a directory literal
// (`join(base, name)`, where base and name come from outside); a root under a name without ROOT; a glob from ROOT with a broad pattern
// like `**/*`; reading from a spawned process (git, bun, npm) and through someone else's helper; a canon package name passed
// somewhere other than packageDir; a directory given as a literal to one's own helper (`filesUnder('fixtures')`).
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

// What a file imports. The transpiler sees code, not fixture strings, but drops type imports: the word `type`
// is stripped before it, and an `import type` becomes an ordinary import. An `import('…')` in a type position the transpiler
// drops without a trace: every `import('…')` is also looked for by text, in fixtures and comments too.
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

// A canon package is a package with a canon/ directory: that is how the engine reads it too.
const canonPackages = (): string[] =>
	readdirSync(PACKAGES).filter((name) => existsSync(join(PACKAGES, name, 'canon')));

// The canon packages and their root directories. A canon package name in text is not a path and is allowed.
const CANON_PATH =
	/packages\/(?:stack|oxlint-config|tsconfig)(?![\w-])|(['"`])packages\1\s*,\s*(['"`])(?:stack|oxlint-config|tsconfig)\2/g;
const CANON_IMPORT = /^@alxwlw\/(?:canon|stack|oxlint-config|tsconfig)(?:\/|$)/;
// Canon fixtures: a read, not a word. The renovate/ directory is our own: it holds the forwards of former preset addresses.
const CANON_DIR_READ =
	/\b(?:join|resolve)\(\s*(?:\w*ROOT\w*|import\.meta\.dir\s*,\s*(['"`])\.\.\1)\s*,\s*(['"`])fixtures(?:\2|\/)[^)]*\)|(['"`])(?:\.\.\/)*fixtures\/[^'"`\n]*\3/g;
// A canon package name where a package directory is expected.
const CANON_PACKAGE_DIR = /\bpackageDir\(\s*(['"`])(?:stack|oxlint-config|tsconfig)\1\s*\)/g;

// Violations of a product file: "import: <specifier>", then "text: <match>".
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

// Imports of a product package file that lead into tests/: the package is published without them.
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

// The canon names in the samples are assembled from parts: this file itself obeys the product rule.
const STACK = 'st' + 'ack';
const FIXTURES = 'fix' + 'tures';
const PRESETS = 'reno' + 'vate';

test('there is no canon in the repository: no package has a canon/ directory', () => {
	expect(readdirSync(PACKAGES)).toContain('engine');
	expect(canonPackages()).toStrictEqual([]);
});

describe('the product does not read the canon', () => {
	test('the files of tests/ and scripts/ are listed', () => {
		const names = productFiles.map((f) => relative(ROOT, f));
		expect(names).toContain('tests/layout.test.ts');
		expect(names).toContain('tests/testkit-calls.ts');
		expect(names).toContain('scripts/publish-guard.test.ts');
	});

	test('no file of tests/ or scripts/ names or reads the canon', () => {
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
	])('the rule catches: %s', (sample, expected) => {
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
	])('the rule lets through: %s', (sample) => {
		expect(productViolations(sample)).toStrictEqual([]);
	});
});

describe('product packages do not import tests/', () => {
	const files = ['engine', 'repo-rules'].flatMap((p) => sourcesUnder(join(PACKAGES, p, 'src')));

	test('the files of engine and repo-rules are listed', () => {
		expect(files).toContain(join(PACKAGES, 'engine', 'src', 'main.ts'));
		expect(files).toContain(join(PACKAGES, 'repo-rules', 'src', 'main.mjs'));
	});

	test('no import leads into tests/', () => {
		expect(dirty(files, (f) => testsImports(f, read(f)))).toStrictEqual({});
	});

	const from = join(PACKAGES, 'engine', 'src', 'x.ts');

	test.each(['../../../tests/testkit-calls.ts', '../../../tests'])(
		'the rule catches: %s',
		(spec) => {
			expect(testsImports(from, `import { a } from '${spec}';`)).toStrictEqual([spec]);
		},
	);

	test.each(['./testkit.ts', '../../repo-rules/src/main.mjs', 'node:test'])(
		'the rule lets through: %s',
		(spec) => {
			expect(testsImports(from, `import { a } from '${spec}';`)).toStrictEqual([]);
		},
	);
});
