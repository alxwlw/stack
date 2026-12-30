import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { releasePackages } from '../packages/engine/src/release.ts';
import { ROOT } from '../packages/engine/src/testkit.ts';
import { ACTIONS, declaresWorkflowCall, WORKFLOWS } from './testkit-calls.ts';

// README is the face of the product: its tables name exactly what the repository releases and serves at `@v1`.

// The first column of all README tables: header → cells of the rows.
function tables(): Record<string, string[]> {
	const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
	const found: Record<string, string[]> = {};
	for (const [table] of readme.matchAll(/(?:^\|.*\n)+/gm)) {
		const [header = '', , ...rows] = table
			.trimEnd()
			.split('\n')
			.map((line) => line.split('|')[1]?.trim() ?? '');
		found[header] = [...(found[header] ?? []), ...rows];
	}
	return found;
}

const quoted = (names: string[]): string[] => names.map((name) => `\`${name}\``).toSorted();

test('README names every package, every reusable workflow and every action, and nothing extra', () => {
	const published = releasePackages(ROOT).filter((p) => p.published);
	expect(published.map((p) => p.dir)).toStrictEqual(['engine', 'repo-rules']);
	const packages = published.map((p) => p.name);
	const workflows = readdirSync(join(ROOT, WORKFLOWS)).filter((file) =>
		declaresWorkflowCall(
			(parseYaml(readFileSync(join(ROOT, WORKFLOWS, file), 'utf8')) as { on?: unknown }).on,
		),
	);
	const actions = readdirSync(join(ROOT, ACTIONS));
	const named = tables();
	expect(
		Object.fromEntries(Object.entries(named).map(([header, cells]) => [header, cells.toSorted()])),
	).toStrictEqual({
		Package: quoted(packages),
		Workflow: quoted(workflows),
		Action: quoted(actions),
		Repository: quoted(['alxwlw/canon', 'alxwlw/stack']),
	});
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
