import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { releasePackages } from '../packages/engine/src/release.ts';
import { ROOT } from '../packages/engine/src/testkit.ts';
import { ACTIONS, declaresWorkflowCall, WORKFLOWS } from './testkit-calls.ts';
import { workflowsSection } from './testkit-docs.ts';

// The tables of README and of the head of docs/workflows.md name exactly what the repository releases and serves at `@v1`.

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

const quoted = (names: string[]): string[] => names.map((name) => `\`${name}\``).toSorted();

test('README names every package and both repositories, and nothing extra', () => {
	const published = releasePackages(ROOT).filter((p) => p.published);
	expect(published.map((p) => p.dir)).toStrictEqual(['engine', 'repo-rules']);
	const packages = published.map((p) => p.name);
	expect(tables(readFileSync(join(ROOT, 'README.md'), 'utf8'))).toStrictEqual({
		Package: quoted(packages),
		Repository: quoted(['alxwlw/canon', 'alxwlw/stack']),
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

// The first screen of both repositories is the same: these lines stand verbatim in the canon's README too.
test('right under the README title is the table of the two repositories, verbatim', () => {
	const [title, blank, ...rest] = readFileSync(join(ROOT, 'README.md'), 'utf8').split('\n');
	expect([title, blank]).toStrictEqual(['# stack', '']);
	const table = rest.slice(0, rest.indexOf(''));
	expect(
		table.map((line) =>
			line
				.split('|')
				.slice(1, -1)
				.map((cell) => cell.trim().replace(/^-+$/, '---')),
		),
	).toStrictEqual([
		['Repository', 'What it is', 'Go there to'],
		['---', '---', '---'],
		[
			'`alxwlw/stack`',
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
