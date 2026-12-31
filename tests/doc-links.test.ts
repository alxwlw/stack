import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import { expect, test } from 'bun:test';

import { ROOT } from '../packages/engine/src/testkit.ts';

// Link guard: a relative link of a repository document leads to an existing file, and its anchor to a heading.
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

const markdownIn = (dir: string): string[] =>
	readdirSync(join(ROOT, dir))
		.filter((name) => name.endsWith('.md'))
		.map((name) => `${dir}/${name}`);

const documents = (): string[] => [
	'README.md',
	'GLOSSARY.md',
	'CONTRIBUTING.md',
	'SECURITY.md',
	...markdownIn('docs'),
	...readdirSync(join(ROOT, 'packages'))
		.map((pkg) => `packages/${pkg}/README.md`)
		.filter((file) => existsSync(join(ROOT, file))),
];

// Lines outside code blocks: a block holds neither headings nor links.
function prose(text: string): string[] {
	let fence: string | undefined;
	return text.split('\n').filter((line) => {
		const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence === undefined) {
			fence = mark;
			return mark === undefined;
		}
		if (mark?.startsWith(fence) === true) fence = undefined;
		return false;
	});
}

// The GitHub rule: lower case, spaces → `-`, punctuation but `-` and `_` removed, a repeat gets `-1`, `-2`, …
function anchors(text: string): Set<string> {
	const found = new Set<string>();
	const seen = new Map<string, number>();
	for (const line of prose(text)) {
		const heading = /^#{1,6}\s+(.*?)\s*$/.exec(line)?.[1];
		if (heading === undefined) continue;
		const slug = heading
			.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
			.toLowerCase()
			.replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, '')
			.replaceAll(' ', '-');
		const repeat = seen.get(slug) ?? 0;
		seen.set(slug, repeat + 1);
		found.add(repeat === 0 ? slug : `${slug}-${repeat}`);
	}
	return found;
}

// Link addresses without a scheme; `[…](…)` inside inline code is not a link. Inline code does not leave its paragraph:
// a lone backtick would otherwise pair with a later backtick and hide the links between them. A list item is a paragraph
// boundary too: a tight list has no blank lines between its items.
const links = (text: string): string[] =>
	prose(text)
		.join('\n')
		.split(/\n\s*\n|\n(?=\s*(?:[-*+]|\d+[.)])\s)/)
		.flatMap((block) => [
			...block.replace(/(`+)(?:(?!\1)[\s\S])+?\1/g, 'code').matchAll(/\]\(([^)\s]+)[^)]*\)/g),
		])
		.map((match) => match[1] ?? '')
		.filter((url) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url));

// Why the link leads nowhere; undefined — it leads somewhere.
function broken(document: string, url: string): string | undefined {
	const [path = '', anchor] = url.split('#');
	const target = path === '' ? document : relative(ROOT, join(ROOT, dirname(document), path));
	if (target.startsWith('..') || !existsSync(join(ROOT, target))) return 'no such file';
	if (anchor === undefined) return undefined;
	const isFile = statSync(join(ROOT, target)).isFile();
	return isFile && anchors(read(target)).has(anchor) ? undefined : 'no such heading';
}

test('a relative link of a document leads to a repository file, and its anchor to a heading', () => {
	const checked = documents().flatMap((document) =>
		links(read(document)).map((url) => ({ document, url })),
	);
	// The guard must not go silently empty: documents both from the root and from packages, links both in the root and in docs.
	expect(documents()).toContain('GLOSSARY.md');
	expect(documents()).toContain('packages/engine/README.md');
	expect(checked).toContainEqual({ document: 'README.md', url: 'docs/release.md' });
	expect(checked).toContainEqual({ document: 'docs/release.md', url: '../GLOSSARY.md' });
	expect(checked).toContainEqual({
		document: 'CONTRIBUTING.md',
		url: 'docs/release.md#changesets',
	});
	expect(checked).toContainEqual({
		document: 'SECURITY.md',
		url: 'docs/canon-author.md#pinning-a-commit-instead-of-v1',
	});
	expect(
		checked.flatMap(({ document, url }) => {
			const why = broken(document, url);
			return why === undefined ? [] : [`${document}: ${url} — ${why}`];
		}),
	).toStrictEqual([]);
});

test('`docs/cli.md` exists and names all sections', () => {
	const sections = prose(read('docs/cli.md')).filter((line) => line.startsWith('## '));
	expect(sections).toStrictEqual([
		'## Commands',
		'## The config file',
		'## Files and seeds',
		'## Catalogs',
		'## Copies of pins',
		'## Check',
		'## Sync pull request',
		'## Exceptions',
	]);
});

test('`docs/rules.md` exists and names all sections', () => {
	const sections = prose(read('docs/rules.md')).filter((line) => /^###? /.test(line));
	expect(sections).toStrictEqual([
		'## Peer dependencies',
		'## Repo rules',
		'## Guardrails',
		'### Inputs',
		'### Versions and binaries',
		'### What the repository provides',
		'### Commits of a pull request',
		'### Secrets in the output and holding a finding',
		'### The threshold',
		'### Findings and notes',
		'### Running the tools by hand',
		'### Workflow hygiene',
	]);
});

test('`docs/workflows.md` exists and names all sections', () => {
	const sections = prose(read('docs/workflows.md')).filter((line) => line.startsWith('## '));
	expect(sections).toStrictEqual([
		'## Reusable workflows',
		'## Actions',
		'## Another canon',
		'## Setup action',
		'## Check',
		'## Gates',
		'## Service containers',
		'## Sync and rollout',
		'## GitHub Release',
		'## Renovate',
		'## Post-sync on Renovate branches',
		'## Variables and secrets',
		'## History in pull requests',
		'## Secret scanning',
	]);
});

test('the guard reads anchors and links the way GitHub does', () => {
	const text = [
		'## The `.a_b` file, again: yes-no',
		'## Twice',
		'## Twice',
		'## [Linked](x.md) title',
		'```md',
		'## Inside a block',
		'[inside](gone.md)',
		'```',
		// A block of four backticks is not closed by a line of three.
		'````md',
		'```',
		'[nested](gone.md)',
		'````',
		'`[code](gone.md)` [kept](a.md#b "title") [web](https://example.test/x)',
	].join('\n');
	expect([...anchors(text)]).toStrictEqual([
		'the-a_b-file-again-yes-no',
		'twice',
		'twice-1',
		'linked-title',
	]);
	expect(links(text)).toStrictEqual(['x.md', 'a.md#b']);
});

test('a lone backtick does not hide the links of the next paragraph', () => {
	const text = ['A lone ` mark.', '', '[x](gone.md) and `code`.'].join('\n');
	expect(links(text)).toStrictEqual(['gone.md']);
});

test('a lone backtick does not hide the links of the next item of a tight list', () => {
	for (const mark of ['-', '*', '+', '1.', '2)']) {
		const text = [`${mark} a lone \` tick`, `${mark} [x](gone.md) and \`code\``].join('\n');
		expect(links(text)).toStrictEqual(['gone.md']);
	}
});

test('the guard tells apart a file outside the repository, a missing file and a missing heading', () => {
	expect(broken('README.md', 'gone.md')).toBe('no such file');
	// The directory above the repository exists on disk but is not a file of the repository.
	expect(broken('README.md', '..')).toBe('no such file');
	expect(broken('docs/release.md', '../packages#x')).toBe('no such heading');
	expect(broken('docs/release.md', '#no-such')).toBe('no such heading');
	expect(broken('docs/release.md', '#a-new-major')).toBeUndefined();
});
