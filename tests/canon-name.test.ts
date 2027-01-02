// The package of the author's canon is called @alxwlw/canon. The former name stays only where a document speaks about
// former versions, and the shared workflows name the package only as the default of the package input: the rest comes from the inputs.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { expect, test } from 'bun:test';

const ROOT = join(import.meta.dir, '..');
const EITHER_NAME = /@alxwlw\/(?:canon|stack)(?![\w-])/;
const FORMER_NAME = /(?<![\w@-])@alxwlw\/stack(?![\w-])/;

const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const filesUnder = (dir: string): string[] =>
	readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(ROOT, join(e.parentPath, e.name)))
		.toSorted();
const markdownIn = (dir: string): string[] =>
	readdirSync(join(ROOT, dir))
		.filter((f) => f.endsWith('.md'))
		.map((f) => `${dir}/${f}`);

/** Lines of the files that hold the name: "file: line without indentation". */
const linesWith = (files: readonly string[], name: RegExp): string[] =>
	files.flatMap((f) =>
		read(f)
			.split('\n')
			.filter((l) => name.test(l))
			.map((l) => `${f}: ${l.trim()}`),
	);

test('in .github/** the canon package name is only the default of the package input', () => {
	const files = filesUnder('.github');
	expect(files).toContain('.github/actions/setup/action.yml');
	expect(linesWith(files, EITHER_NAME)).toStrictEqual([
		".github/workflows/check.yml: default: '@alxwlw/canon'",
		".github/workflows/sync.yml: default: '@alxwlw/canon'",
	]);
});

test('the former name stands in documents only where they speak about former versions', () => {
	const docs = [
		'README.md',
		'GLOSSARY.md',
		...markdownIn('docs'),
		...readdirSync(join(ROOT, 'packages')).flatMap((p) =>
			markdownIn(`packages/${p}`).filter((f) => f.endsWith('/README.md')),
		),
	];
	expect(docs).toContain('packages/engine/README.md');
	const found = linesWith(docs, FORMER_NAME);
	expect(found).toHaveLength(1);
	expect(found[0]).toStartWith('docs/workflows.md: ');
	expect(found[0]).toContain('1.30.0');
});

test.each([
	'`@alxwlw/stack`',
	'https://www.npmjs.com/package/@alxwlw/stack',
	'bunx @alxwlw/stack@1.29.1',
])('the former name is caught: %s', (sample) => {
	expect(FORMER_NAME.test(sample)).toBe(true);
});

// Names that only start like the former one, written in parts: tests/product-name.test.ts reads this file.
test.each([`@alxwlw/stack-${'engine'}`, '@alxwlw/canon', `github>alxwlw/${'stack'}//renovate`])(
	'the former name is not caught: %s',
	(sample) => {
		expect(FORMER_NAME.test(sample)).toBe(false);
	},
);
