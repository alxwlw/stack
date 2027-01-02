import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { contractOf, WORKFLOWS } from './testkit-calls.ts';
import { workflowsSection, yamlBlocks } from './testkit-docs.ts';

// The "Gates" section of docs/workflows.md is checked against the workflow itself: the input table against its inputs, the
// call example against the call file that `create` writes, and the same inputs.

type Caller = {
	on?: { pull_request?: { types?: string[] }; push?: unknown };
	permissions?: unknown;
	concurrency?: unknown;
	jobs?: Record<string, { uses?: string; with?: Record<string, unknown> }>;
};

const TEMPLATE_CHECK =
	'packages/engine/template/public/packages/canon/canon/files/__COMMAND__-check.yml';

const inputs = () => contractOf(`${WORKFLOWS}gates.yml`).inputs;

test('docs/workflows.md: the gates.yml input table is exactly the workflow inputs, in order, with their defaults', () => {
	const rows = workflowsSection('Gates')
		.split('\n')
		.filter((line) => line.startsWith('|'))
		.slice(2)
		.map((row) =>
			row
				.split('|')
				.slice(1, 3)
				.map((cell) => cell.trim()),
		);
	const expected = Object.entries(inputs()).map(([name, spec]) => [
		`\`${name}\``,
		spec.default === '' ? 'empty' : `\`${String(spec.default)}\``,
	]);
	expect(rows).toStrictEqual(expected);
});

test('docs/workflows.md: the gates.yml call example works', () => {
	const blocks = yamlBlocks(workflowsSection('Gates'));
	expect(blocks).toHaveLength(1);
	const caller = parseYaml(blocks[0] ?? '') as Caller;
	// Without ready_for_review a PR taken out of draft would not get a single run.
	expect(caller.on?.pull_request?.types).toStrictEqual([
		'opened',
		'synchronize',
		'reopened',
		'ready_for_review',
	]);
	expect(caller.on?.push).toStrictEqual({ branches: ['main'] });
	expect(caller.permissions).toStrictEqual({ contents: 'read' });
	const template = parseYaml(readFileSync(join(ROOT, TEMPLATE_CHECK), 'utf8')) as Caller;
	expect(template.concurrency).toBeDefined();
	expect(caller.concurrency).toStrictEqual(template.concurrency);
	const jobs = Object.values(caller.jobs ?? {});
	expect(jobs.map((job) => job.uses)).toStrictEqual([
		'alxwlw/keepcanon/.github/workflows/gates.yml@v1',
	]);
	const passed = Object.keys(jobs[0]?.with ?? {});
	expect(passed.length).toBeGreaterThan(0);
	expect(passed.filter((key) => !Object.hasOwn(inputs(), key))).toStrictEqual([]);
});
