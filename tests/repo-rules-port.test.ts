import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { expect, test } from 'bun:test';

import { inProcessRepoRules } from '../packages/engine/src/repo-rules-port.ts';
import { ROOT } from '../packages/engine/src/testkit.ts';

// The engine tests and helpers live in its src/ and next to this file; canon tests are covered by "tests do not import main of
// repo-rules" in owner-guards.test.ts.
const ENGINE_DIR = join(ROOT, 'packages', 'engine', 'src');
const imports = (path: string, kind?: string): string[] =>
	new Bun.Transpiler({ loader: 'ts' })
		.scanImports(readFileSync(path, 'utf8').replace(/^#!.*\n/, ''))
		.filter((i) => kind === undefined || i.kind === kind)
		.map((i) => i.path);
const isKit = (f: string): boolean => /^testkit[^/]*\.ts$/.test(f);
// Source paths without the test helpers; tests come with the helpers (testkit*.ts): a wrapper over main there is a test too.
const sources = (test: boolean): string[] =>
	(test ? [ENGINE_DIR, import.meta.dir] : [ENGINE_DIR]).flatMap((dir) =>
		[...new Bun.Glob('*.{ts,mjs}').scanSync(dir)]
			.filter((f) =>
				test ? f.endsWith('.test.ts') || isKit(f) : !f.endsWith('.test.ts') && !isKit(f),
			)
			.toSorted()
			.map((f) => join(dir, f)),
	);

test('inProcessRepoRules: the real repo-rules in process, the output returned as lines', () => {
	expect(inProcessRepoRules(['--version'], {})).toStrictEqual({
		code: 0,
		out: (
			JSON.parse(readFileSync(join(ROOT, 'packages/repo-rules/package.json'), 'utf8')) as {
				version: string;
			}
		).version,
		err: '',
	});
});

test('@alxwlw/repo-rules is imported by exactly two files, the process wrapper and the adapter, both by package name', () => {
	const importers = sources(false).filter((f) => imports(f).includes('@alxwlw/repo-rules'));
	expect(importers.map((f) => basename(f))).toStrictEqual(['main.ts', 'repo-rules-port.ts']);
	for (const f of importers) {
		expect(imports(f).filter((p) => p.includes('repo-rules/'))).toStrictEqual([]);
	}
});

test('tests do not import main of repo-rules: it is called through inProcessRepoRules', () => {
	const direct = sources(true).filter((f) =>
		imports(f, 'import-statement').includes('@alxwlw/repo-rules'),
	);
	expect(direct).toStrictEqual([]);
});
