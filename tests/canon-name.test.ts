// Пакет канона автора называется @alxwlw/canon. Прежнее имя остаётся только там, где речь о прежних версиях, а общие
// workflow называют пакет лишь умолчанием входа package: остальное берётся из входов.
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

/** Строки файлов, где встречается имя: «файл: строка без отступа». */
const linesWith = (files: readonly string[], name: RegExp): string[] =>
	files.flatMap((f) =>
		read(f)
			.split('\n')
			.filter((l) => name.test(l))
			.map((l) => `${f}: ${l.trim()}`),
	);

test('в .github/** имя пакета канона — только умолчание входа package', () => {
	const files = filesUnder('.github');
	expect(files).toContain('.github/actions/setup/action.yml');
	expect(linesWith(files, EITHER_NAME)).toStrictEqual([
		".github/workflows/check.yml: default: '@alxwlw/canon'",
		".github/workflows/sync.yml: default: '@alxwlw/canon'",
	]);
});

test('прежнее имя в документах — только там, где речь о прежних версиях', () => {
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
])('прежнее имя ловится: %s', (sample) => {
	expect(FORMER_NAME.test(sample)).toBe(true);
});

test.each(['@alxwlw/stack-engine', '@alxwlw/canon', 'github>alxwlw/stack//renovate'])(
	'прежнее имя не ловится: %s',
	(sample) => {
		expect(FORMER_NAME.test(sample)).toBe(false);
	},
);
