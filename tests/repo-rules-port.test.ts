import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { expect, test } from 'bun:test';

import { inProcessRepoRules } from '../packages/engine/src/repo-rules-port.ts';
import { ROOT } from '../packages/engine/src/testkit.ts';

// Тесты и помощники движка — в его src/ и рядом с этим файлом; тесты канона смотрит «тесты не импортируют main
// repo-rules» в owner-guards.test.ts.
const ENGINE_DIR = join(ROOT, 'packages', 'engine', 'src');
const imports = (path: string, kind?: string): string[] =>
	new Bun.Transpiler({ loader: 'ts' })
		.scanImports(readFileSync(path, 'utf8').replace(/^#!.*\n/, ''))
		.filter((i) => kind === undefined || i.kind === kind)
		.map((i) => i.path);
const isKit = (f: string): boolean => /^testkit[^/]*\.ts$/.test(f);
// Пути исходников без помощников тестов; тесты — вместе с помощниками (testkit*.ts): обёртка над main там же тест.
const sources = (test: boolean): string[] =>
	(test ? [ENGINE_DIR, import.meta.dir] : [ENGINE_DIR]).flatMap((dir) =>
		[...new Bun.Glob('*.{ts,mjs}').scanSync(dir)]
			.filter((f) =>
				test ? f.endsWith('.test.ts') || isKit(f) : !f.endsWith('.test.ts') && !isKit(f),
			)
			.toSorted()
			.map((f) => join(dir, f)),
	);

test('inProcessRepoRules: настоящий repo-rules в процессе, вывод — строками в ответе', () => {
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

test('@alxwlw/repo-rules берут ровно два файла — обёртка процесса и adapter, оба по имени пакета', () => {
	const importers = sources(false).filter((f) => imports(f).includes('@alxwlw/repo-rules'));
	expect(importers.map((f) => basename(f))).toStrictEqual(['main.ts', 'repo-rules-port.ts']);
	for (const f of importers) {
		expect(imports(f).filter((p) => p.includes('repo-rules/'))).toStrictEqual([]);
	}
});

test('тесты не импортируют main repo-rules: он зовётся через inProcessRepoRules', () => {
	const direct = sources(true).filter((f) =>
		imports(f, 'import-statement').includes('@alxwlw/repo-rules'),
	);
	expect(direct).toStrictEqual([]);
});
