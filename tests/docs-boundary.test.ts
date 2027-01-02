import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';

// The boundary with the canon: the mechanisms are described here, so documents do not link to sections and files of the
// canon's README — those are leaving it. And the site is rebuilt on an edit of any document.
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

const documents = (): string[] =>
	[
		'README.md',
		'GLOSSARY.md',
		'CONTRIBUTING.md',
		'SECURITY.md',
		'docs/**/*.md',
		'packages/*/README.md',
	]
		.flatMap((pattern) => [...new Bun.Glob(pattern).scanSync(ROOT)])
		// Decision records are history: their links are not rewritten.
		.filter((file) => !file.startsWith('docs/adr/'))
		.toSorted();

test('documents link to neither a section nor a file of the canon repository', () => {
	const checked = documents();
	// The guard must not go silently empty.
	for (const file of [
		'README.md',
		'GLOSSARY.md',
		'SECURITY.md',
		'docs/cli.md',
		'packages/engine/README.md',
	]) {
		expect(checked).toContain(file);
	}
	expect(
		checked.flatMap((file) =>
			[...read(file).matchAll(/alxwlw\/canon(?:#|\/blob\/)\S*/g)].map((m) => `${file}: ${m[0]}`),
		),
	).toStrictEqual([]);
});

test('README links to the canon repository twice: on the first screen and in the section about the canon of the author', () => {
	const linking = read('README.md')
		.split(/^## /m)
		.flatMap((section) =>
			[...section.matchAll(/github\.com\/alxwlw\/canon(?![\w-])/g)].map(
				() => section.split('\n')[0],
			),
		);
	// The text before the first section starts with the title.
	expect(linking).toStrictEqual(['# keepcanon', 'The canon of the author']);
});

test('the check job of the site builds the section of this product', () => {
	const site = parseYaml(read('.github/workflows/site-docs.yml')) as {
		jobs: { check: { with: { product: string } } };
	};
	expect(site.jobs.check.with.product).toBe('keepcanon');
});

test('`push.paths` of the site names each of its documents and the workflow itself', () => {
	const workflow = '.github/workflows/site-docs.yml';
	const { paths } = (parseYaml(read(workflow)) as { on: { push: { paths: string[] } } }).on.push;
	const docs = readdirSync(join(ROOT, 'docs'))
		.filter((name) => name.endsWith('.md'))
		.map((name) => `docs/${name}`);
	expect(docs).toContain('docs/release.md');
	const needed = [...docs, 'README.md', 'GLOSSARY.md', 'packages/repo-rules/README.md', workflow];
	expect(needed.filter((path) => !paths.includes(path))).toStrictEqual([]);
});
