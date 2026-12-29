import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';

// Граница с каноном: механизмы описаны здесь, поэтому документы не ссылаются на разделы и файлы README канона —
// они оттуда уходят. И сайт пересобирается на правку любого документа.
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

const documents = (): string[] =>
	['README.md', 'GLOSSARY.md', 'docs/**/*.md', 'packages/*/README.md']
		.flatMap((pattern) => [...new Bun.Glob(pattern).scanSync(ROOT)])
		// Записи решений — история: их ссылки не переписывают.
		.filter((file) => !file.startsWith('docs/adr/'))
		.toSorted();

test('документы не ссылаются ни на раздел, ни на файл репозитория канона', () => {
	const checked = documents();
	// Сторож не должен молча опустеть.
	for (const file of ['README.md', 'GLOSSARY.md', 'docs/cli.md', 'packages/engine/README.md']) {
		expect(checked).toContain(file);
	}
	expect(
		checked.flatMap((file) =>
			[...read(file).matchAll(/alxwlw\/canon(?:#|\/blob\/)\S*/g)].map((m) => `${file}: ${m[0]}`),
		),
	).toStrictEqual([]);
});

test('README ссылается на репозиторий канона один раз — в разделе о каноне автора', () => {
	const linking = read('README.md')
		.split(/^## /m)
		.flatMap((section) =>
			[...section.matchAll(/github\.com\/alxwlw\/canon(?![\w-])/g)].map(
				() => section.split('\n')[0],
			),
		);
	expect(linking).toStrictEqual(['The canon of the author']);
});

test('`push.paths` сайта называет каждый его документ и сам workflow', () => {
	const workflow = '.github/workflows/site-docs.yml';
	const { paths } = (parseYaml(read(workflow)) as { on: { push: { paths: string[] } } }).on.push;
	const docs = readdirSync(join(ROOT, 'docs'))
		.filter((name) => name.endsWith('.md'))
		.map((name) => `docs/${name}`);
	expect(docs).toContain('docs/release.md');
	const needed = [...docs, 'README.md', 'GLOSSARY.md', 'packages/repo-rules/README.md', workflow];
	expect(needed.filter((path) => !paths.includes(path))).toStrictEqual([]);
});
