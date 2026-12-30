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

import { expect, test } from 'bun:test';

import {
	isTest,
	isTestkit,
	manifestCorrections,
	packageSides,
	packedPaths,
} from '../packages/engine/src/testkit-pack.ts';

const ROOT = join(import.meta.dir, '..');

// Derived, not listed (DP-027): packageSides puts every package on one side; the other one gates the canon.
const packages = packageSides(ROOT).product;
const packageDir = (name: string): string => join(ROOT, 'packages', name);

test('the manifest gate finds the workspace packages', () => {
	// The list of the product side is named here: a package that dropped out of it would go to the canon side and out of this check: the repository has no canon packages.
	expect(packages.map((p) => p.dir)).toStrictEqual(['engine', 'repo-rules']);
});

for (const pkg of packages) {
	test(`npm does not correct the manifest of ${pkg.name} on publish`, () => {
		expect(manifestCorrections(packageDir(pkg.dir))).toStrictEqual([]);
		// Timeout 30 s: npm goes to the registry, on a CI runner that hits the default 5 s.
	}, 30_000);
}

test('repo-rules is importable by package name: main and run', async () => {
	// The package is not visible by name from tests/: the name is resolved from the engine, which depends on it.
	const entry = Bun.resolveSync('@alxwlw/repo-rules', join(ROOT, 'packages', 'engine'));
	const m = (await import(entry)) as Record<string, unknown>;
	expect(Object.keys(m).sort()).toStrictEqual(['main', 'run']);
});

test('markdownlint-cli2 is an exact dependency of the engine, the runner is among the published files', () => {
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

/**
 * Tarball closure: every import of a `.ts`/`.mjs` file from `files` is either relative and also lies in
 * `files`, or is named in `deps` (or is `node:*`, `bun`, `bun:*`). Returns lines
 * `<file>: <specifier>`, sorted.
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
		// The transpiler does not read the interpreter line of a binary.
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

/** A package of a single package.json in a temporary directory. */
function withPackage(manifest: object, run: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), 'packed-paths-'));
	try {
		writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test('packedPaths names the contents without packing: no archive is left in the package directory', () => {
	withPackage({ name: 'probe', version: '1.0.0' }, (dir) => {
		expect(packedPaths(dir)).toStrictEqual(['package.json']);
		expect(readdirSync(dir)).toStrictEqual(['package.json']);
	});
}, 30_000);

test('packedPaths: a failure of npm pack is an error, not an empty list', () => {
	withPackage({}, (dir) => {
		expect(() => packedPaths(dir)).toThrow();
	});
}, 30_000);

for (const pkg of packages) {
	test(`the tarball of ${pkg.name} holds no test files`, () => {
		const paths = packedPaths(packageDir(pkg.dir));
		expect(paths).toContain('package.json');
		expect(paths.filter(isTest)).toStrictEqual([]);
	}, 30_000);
}

// TypeScript does not infer the types of an entry from JavaScript in node_modules: without a declaration a canon with checkJs gets TS7016.
test.each([
	['engine', './start', './src/start-exports.d.mts'],
	['repo-rules', '.', './src/main-exports.d.mts'],
])(
	'%s: the entry %s declares its types with a file from the tarball',
	(dir, entry, types) => {
		const manifest = JSON.parse(
			readFileSync(join(ROOT, 'packages', dir, 'package.json'), 'utf8'),
		) as { exports: Record<string, { types?: string }> };
		expect(manifest.exports[entry]?.types).toBe(types);
		expect(packedPaths(packageDir(dir))).toContain(normalize(types));
	},
	30_000,
);

test('engine: the tarball holds the whole testkit from disk', () => {
	const onDisk = readdirSync(join(ROOT, 'packages', 'engine', 'src'))
		.map((f) => `src/${f}`)
		.filter(isTestkit)
		.toSorted();
	expect(onDisk).toContain('src/testkit-preload.ts');
	expect(packedPaths(packageDir('engine')).filter(isTestkit).toSorted()).toStrictEqual(onDisk);
}, 30_000);

test('engine: a tarball with the entry, the entry type declaration and the markdownlint runner', () => {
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

test('engine: every import of the tarball leads into the tarball or into dependencies', () => {
	const dir = join(ROOT, 'packages', 'engine');
	const paths = packedPaths(packageDir('engine'));
	const deps = Object.keys(
		(
			JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
				dependencies: Record<string, string>;
			}
		).dependencies,
	);
	// template/ holds no engine modules: its import has a placeholder for a name; it is checked by tests/template.test.ts.
	const own = paths.filter((p) => !p.startsWith('template/'));
	expect(own.filter((p) => p.endsWith('.ts')).length).toBeGreaterThan(50);
	expect(own).toContain('src/testkit.ts');
	const read = (p: string) => readFileSync(join(dir, p), 'utf8');
	expect(closureMisses(own, read, deps)).toStrictEqual([]);
	// Reverse control: the filter sees the dynamic import from start.mjs.
	const withoutMain = own.filter((p) => p !== 'src/main.ts');
	expect(closureMisses(withoutMain, read, deps)).toContain('src/start.mjs: ./main.ts');
}, 30_000);

// npm itself drops .gitignore and .npmrc from the archive and reads nested .npmignore and files: a template file that is not
// there will not be written by `stack-engine create`.
test('engine: the tarball holds every template file of a canon repository', () => {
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

test('closureMisses catches a file outside the tarball and a package outside dependencies', () => {
	const text =
		"import { b } from './b.ts'; import x from 'left-pad'; import { join } from 'node:path';";
	expect(closureMisses(['src/a.ts'], () => text, [])).toStrictEqual([
		'src/a.ts: ./b.ts',
		'src/a.ts: left-pad',
	]);
	expect(closureMisses(['src/a.ts', 'src/b.ts'], () => text, ['left-pad'])).toStrictEqual([]);
});

// The engine reads a canon from the package handed to it and does not itself depend on a canon.
type Manifest = {
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
};

const ENGINE = JSON.parse(
	readFileSync(join(ROOT, 'packages', 'engine', 'package.json'), 'utf8'),
) as Manifest;
const CANON = { name: '@alxwlw/canon' };

test('the engine does not depend on a canon package', () => {
	const fields = [
		'dependencies',
		'devDependencies',
		'peerDependencies',
		'optionalDependencies',
	] as const;
	expect(
		fields.flatMap((f) => Object.keys(ENGINE[f] ?? {})).filter((n) => n === CANON.name),
	).toStrictEqual([]);
});
