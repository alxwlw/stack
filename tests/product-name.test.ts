// The product was renamed: the package and its command are `keepcanon`, the repository is `alxwlw/keepcanon`. The former
// names stay in history (changelogs, ADRs, changesets), in the section of the guide about them, and in the references to
// pull requests, issues and releases of the former repository: their numbers live there.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { ROOT } from '../packages/engine/src/testkit.ts';

// `\\?\/`: the address stands in regex literals with an escaped slash too. `@alxwlw/stack` is not the address but the
// former package of the canon: tests/canon-name.test.ts holds it.
const FORMER = /stack-engine|(?<!@)alxwlw\\?\/stack(?![\w-])(?!#\d|\/(?:pull|issues|releases)\/)/;
const HISTORY = /^(?:packages\/[^/]+\/CHANGELOG\.md|docs\/adr\/.*|\.changeset\/[^/]+\.md)$/;
const SELF = 'tests/product-name.test.ts';
const GUIDE = 'docs/canon-author.md';
const SECTION = '## The former name';

const files = Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: ROOT })
	.stdout.toString()
	.split('\0')
	.filter((file) => file !== '' && !HISTORY.test(file) && file !== SELF);

/** "file:line" of every line with a former name; in the guide the section about them is passed over. */
function finds(file: string, text: string): string[] {
	let about = false;
	return text.split('\n').flatMap((line, i) => {
		if (file === GUIDE && line.startsWith('## ')) about = line === SECTION;
		return !about && FORMER.test(line) ? [`${file}:${i + 1}`] : [];
	});
}

test('the walk sees the workflows, the template and the documents', () => {
	expect(files).toContain('.github/workflows/sync.yml');
	expect(files).toContain('packages/engine/template/common/_github/workflows/ci.yml');
	expect(files).toContain('README.md');
});

test('the former names stand only in the section about them', () => {
	expect(
		files.flatMap((file) => finds(file, readFileSync(join(ROOT, file), 'utf8'))),
	).toStrictEqual([]);
});

test('a reference to a pull request of the former repository is not a find', () => {
	const references = [
		'alxwlw/stack#54',
		'https://github.com/alxwlw/stack/pull/54',
		'https://github.com/alxwlw/stack/issues/54',
		'https://github.com/alxwlw/stack/releases/tag/v1.30.0',
		'`@alxwlw/stack`',
	];
	expect(finds('README.md', references.join('\n'))).toStrictEqual([]);
	const addresses = [
		'uses: alxwlw/stack/.github/actions/setup@v1',
		'bunx @alxwlw/stack-engine create',
		'git+https://github.com/alxwlw/stack.git',
		String.raw`/^alxwlw\/stack\//`,
	];
	expect(finds('README.md', addresses.join('\n'))).toStrictEqual([
		'README.md:1',
		'README.md:2',
		'README.md:3',
		'README.md:4',
	]);
});

test('only the section about the former names of the guide is passed over', () => {
	const text = ['stack-engine', SECTION, 'stack-engine', '## Next', 'stack-engine'].join('\n');
	expect(finds(GUIDE, text)).toStrictEqual([`${GUIDE}:1`, `${GUIDE}:5`]);
	expect(finds('README.md', text)).toStrictEqual(['README.md:1', 'README.md:3', 'README.md:5']);
});
