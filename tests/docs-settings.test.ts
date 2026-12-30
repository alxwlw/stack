import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { contractOf, declaresWorkflowCall, ownWorkflows } from './testkit-calls.ts';
import { workflowsSection } from './testkit-docs.ts';

// Two tables of the "Variables and secrets" section: what the reusable workflows take from the settings themselves (`vars.*`
// and `secrets.*` not declared by their `workflow_call`) and which secrets the caller passes to them. Both are listed by
// hand, so they are checked in both directions. Names that only canon files read are not named here.

type Workflow = {
	on?: { workflow_call?: { secrets?: Record<string, unknown> } | null } | string | string[] | null;
};

const SETTING = /\b(vars|secrets)(?:\.([A-Za-z_][\w-]*)|\['([^']+)'\])/g;

// Names are looked for in the parsed YAML: comments do not get into it. JSON.stringify writes a line break
// as `\n`, and without the replacement the letter `n` would stick to `secrets` at the start of the next line.
function settingsOf(text: string): string[] {
	const wf = parseYaml(text) as Workflow;
	const on = typeof wf.on === 'object' && !Array.isArray(wf.on) ? wf.on : null;
	const inputs = Object.keys(on?.workflow_call?.secrets ?? {});
	const found = new Set<string>();
	for (const m of JSON.stringify(wf)
		.replaceAll(/\\[nrt]/g, ' ')
		.matchAll(SETTING)) {
		const name = m[2] ?? m[3] ?? '';
		if (m[1] === 'vars') found.add(`variable ${name}`);
		else if (!inputs.includes(name)) found.add(`secret ${name}`);
	}
	return [...found].toSorted();
}

// Reusable workflows of the repository: paths from the root.
const reusableWorkflows = (): string[] =>
	[...ownWorkflows()]
		.filter(([, text]) => declaresWorkflowCall((parseYaml(text) as Workflow).on))
		.map(([path]) => path);

// Cells of the rows of the section's table whose header starts with the column `first`.
function rows(first: string): string[][] {
	const table = new RegExp(`^\\| ${first} .*\\n(?:\\|.*\\n?)+`, 'm').exec(
		workflowsSection('Variables and secrets'),
	)?.[0];
	if (table === undefined) throw new Error(`docs/workflows.md: no table "${first}"`);
	return table
		.trimEnd()
		.split('\n')
		.slice(2)
		.map((row) =>
			row
				.split('|')
				.slice(1, -1)
				.map((cell) => cell.replaceAll('`', '').trim()),
		);
}

test('docs/workflows.md: the first "Variables and secrets" table names exactly what the reusable workflows read from the settings', () => {
	const read = [
		...new Set(
			reusableWorkflows().flatMap((path) => settingsOf(readFileSync(join(ROOT, path), 'utf8'))),
		),
	].toSorted();
	// Repeats are not collapsed: a name given twice is a mismatch.
	const named = rows('Name')
		.map(([name = '', kind = '']) => `${kind} ${name}`)
		.toSorted();
	expect(named).toStrictEqual(read);
});

test('docs/workflows.md: the second table names exactly the secrets the caller passes, and their workflows', () => {
	const takers = new Map<string, string[]>();
	for (const path of reusableWorkflows()) {
		for (const secret of Object.keys(contractOf(path).secrets)) {
			takers.set(secret, [...(takers.get(secret) ?? []), basename(path)]);
		}
	}
	// A broken walk would give an empty map, and an empty table would pass.
	expect(takers.size).toBeGreaterThan(0);
	const named = rows('Secret').map(([secret = '', workflows = '']) => [
		secret,
		workflows
			.split(',')
			.map((w) => w.trim())
			.toSorted(),
	]);
	const byName = (a: unknown[], b: unknown[]) => String(a[0]).localeCompare(String(b[0]));
	expect(named.toSorted(byName)).toStrictEqual([...takers].toSorted(byName));
});

test('the walk sees nine reusable workflows', () => {
	expect(reusableWorkflows()).toStrictEqual(
		[
			'canon-github-release.yml',
			'canon-publish-registry.yml',
			'canon-publish.yml',
			'canon-rollout.yml',
			'check.yml',
			'gates.yml',
			'renovate-post-sync.yml',
			'renovate.yml',
			'sync.yml',
		].map((f) => `.github/workflows/${f}`),
	);
});

test('`settingsOf`: a comment and a call secret are not settings', () => {
	const yaml = [
		'on:',
		'  workflow_call:',
		'    secrets:',
		'      d:',
		'        required: false',
		'jobs:',
		'  j:',
		'    runs-on: ${{ vars.A }}',
		'    steps:',
		'      # secrets.E only in a comment',
		'      - if: |',
		'          always() &&',
		"          secrets.B != ''",
		'        run: echo',
		'        env:',
		"          C: ${{ vars['C'] }}",
		'          D: ${{ secrets.d }}',
		'',
	].join('\n');
	expect(settingsOf(yaml)).toStrictEqual(['secret B', 'variable A', 'variable C']);
});
