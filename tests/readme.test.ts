import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { releasePackages } from '../packages/engine/src/release.ts';
import { ROOT } from '../packages/engine/src/testkit.ts';
import { ACTIONS, declaresWorkflowCall, WORKFLOWS } from './testkit-calls.ts';
import { docSection, workflowsSection } from './testkit-docs.ts';

// README: the first screen, the order of the sections, and what they promise or repeat from other documents. Its tables,
// and those of the head of docs/workflows.md, name exactly what the repository releases and serves at `@v1`.

const README = readFileSync(join(ROOT, 'README.md'), 'utf8');
const readmeSection = (title: string): string => docSection('README.md', title);
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const withoutLinks = (markdown: string): string => markdown.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');

// The first column of all tables of a Markdown text: header → cells of the rows, sorted.
function tables(markdown: string): Record<string, string[]> {
	const found: Record<string, string[]> = {};
	for (const [table] of markdown.matchAll(/(?:^\|.*\n)+/gm)) {
		const [header = '', , ...rows] = table
			.trimEnd()
			.split('\n')
			.map((line) => line.split('|')[1]?.trim() ?? '');
		found[header] = [...(found[header] ?? []), ...rows];
	}
	return Object.fromEntries(
		Object.entries(found).map(([header, cells]) => [header, cells.toSorted()]),
	);
}

// The cells of the only table of a section, row by row, the header and the line under it included.
function rowsOf(section: string): string[][] {
	return section
		.split('\n')
		.filter((line) => line.startsWith('|'))
		.map((line) =>
			line
				.split('|')
				.slice(1, -1)
				.map((cell) => cell.trim().replace(/^-+$/, '---')),
		);
}

const quoted = (names: string[]): string[] => names.map((name) => `\`${name}\``).toSorted();

test('README names every package, both repositories and the compared tools, and nothing extra', () => {
	const published = releasePackages(ROOT).filter((p) => p.published);
	expect(published.map((p) => p.dir)).toStrictEqual(['engine', 'repo-rules']);
	const packages = published.map((p) => p.name);
	expect(tables(withoutLinks(README))).toStrictEqual({
		Package: quoted(packages),
		Repository: quoted(['alxwlw/canon', 'alxwlw/keepcanon']),
		Tool: ['copier', 'projen', 'repo-file-sync-action', 'ruler'],
	});
});

test('docs/workflows.md opens with every reusable workflow and every action, and nothing extra', () => {
	const workflows = readdirSync(join(ROOT, WORKFLOWS)).filter((file) =>
		declaresWorkflowCall(
			(parseYaml(readFileSync(join(ROOT, WORKFLOWS, file), 'utf8')) as { on?: unknown }).on,
		),
	);
	const actions = readdirSync(join(ROOT, ACTIONS));
	expect(tables(workflowsSection('Reusable workflows'))).toStrictEqual({
		Workflow: quoted(workflows),
	});
	expect(tables(workflowsSection('Actions'))).toStrictEqual({ Action: quoted(actions) });
});

test('the first screen of README: what the tool is for, what it does, which repositories it takes, where the canon of the author is', () => {
	const [title, blank, ...rest] = README.split('\n');
	expect([title, blank]).toStrictEqual(['# keepcanon', '']);
	const screen = rest.join('\n').split(/^## /m)[0] ?? '';
	const paragraphs = screen
		.trim()
		.split(/\n{2,}/)
		.map(oneLine);
	expect(paragraphs).toHaveLength(3);
	expect(paragraphs.slice(0, 2)).toStrictEqual([
		'One style and one stack for every repository your coding agents touch.',
		'Write the versions, lint rules, CI and agent instructions once, in a canon of your own. `sync` puts them into each repository, `check` turns CI red when a copy drifts, and each release opens a pull request everywhere.',
	]);
	expect(paragraphs[2]).toContain('](https://github.com/alxwlw/canon)');
	// A reader with other repositories learns it here, not after the demo.
	expect(
		['TypeScript', 'GitHub', 'pnpm'].filter((name) => !paragraphs[2]?.includes(name)),
	).toStrictEqual([]);
});

test('README goes from the demo to what a canon gives and takes, then to the rest', () => {
	expect([...README.matchAll(/^## (.+)$/gm)].map((match) => match[1])).toStrictEqual([
		'Try it: one minute, no accounts',
		'What you get',
		'What you need',
		'How it differs',
		'Your own canon',
		'Packages',
		'The canon of the author',
		'Docs',
		'Contributing and security',
		'License',
	]);
});

test('README: "What you get" is five items, each with a link to the document that describes it', () => {
	const items = readmeSection('What you get')
		.split(/^- /m)
		.slice(1)
		.map((item) => item.split('\n\n')[0] ?? '');
	expect(items).toHaveLength(5);
	expect(items.filter((item) => !/\]\(docs\/[\w-]+\.md#[\w-]+\)/.test(item))).toStrictEqual([]);
});

test('README: "What you need" names the system library that Node misses on a minimal Linux', () => {
	const item =
		readmeSection('What you need')
			.split(/^- /m)
			.find((entry) => entry.startsWith('**For your canon:**')) ?? '';
	expect(oneLine(item)).toContain('`libatomic.so.1`');
	expect(oneLine(item)).toContain('On Debian and Ubuntu the package is `libatomic1`');
});

// The connect step of a new canon is where the reader meets this floor.
test('README asks a repository for the pnpm that the README of a new canon asks for', () => {
	const connect = readFileSync(join(ROOT, 'packages/engine/template/public/README.md'), 'utf8');
	const [floor = 'no pnpm version in the template'] =
		/pnpm \d+\.\d+\.\d+ or later/.exec(connect) ?? [];
	expect(oneLine(readmeSection('What you need'))).toContain(floor);
});

test('README compares four tools by their own documents, on a named day', () => {
	const section = readmeSection('How it differs');
	const [header, , ...rows] = rowsOf(section);
	expect(header).toStrictEqual([
		'Tool',
		'Best at',
		'How an update reaches a repository',
		'What happens to a local edit',
	]);
	expect(rows.map(([tool = '']) => withoutLinks(tool))).toStrictEqual([
		'repo-file-sync-action',
		'ruler',
		'projen',
		'copier',
	]);
	// The link of the name leads to the tool; how it updates and what it does to an edit have a source each.
	const claims = rows.flatMap((row) => row.slice(2));
	expect(claims).toHaveLength(8);
	expect(claims.filter((claim) => !claim.includes('](https://'))).toStrictEqual([]);
	expect(section).toContain('2026-12-31');
	const said = withoutLinks(section);
	// A version of a tool would be out of date within days.
	expect(said).not.toMatch(/\d+\.\d+/);
	// The comparison says what each tool documents, not that this one stands alone or that another is unable.
	expect(oneLine(said)).not.toMatch(/\b(?:the only|only (?:this tool|we)|cannot|can't)\b/i);
});

// The README of the canon holds the same rows verbatim, on its first screen.
test('README: the section about the canon of the author holds the table of the two repositories, verbatim', () => {
	expect(rowsOf(readmeSection('The canon of the author'))).toStrictEqual([
		['Repository', 'What it is', 'Go there to'],
		['---', '---', '---'],
		[
			'`alxwlw/keepcanon`',
			'the tool: the engine, shared workflows and actions',
			'fix or learn how sync, check and CI work, make your own canon',
		],
		[
			'`alxwlw/canon`',
			"the content: versions, rules and files of the author's repositories",
			'bump a version, change a rule or a shared file',
		],
	]);
});

test('README leads to the rules of contributing and of reporting a vulnerability, with the promise of the latter', () => {
	const section = readmeSection('Contributing and security');
	expect(section).toContain('](CONTRIBUTING.md)');
	expect(section).toContain('](SECURITY.md)');
	const security = readFileSync(join(ROOT, 'SECURITY.md'), 'utf8');
	const [promise = 'no promise in SECURITY.md'] =
		/first answer comes within \d+ days/.exec(security) ?? [];
	expect(oneLine(section)).toContain(promise);
});
