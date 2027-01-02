import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { callProblems, callsOf, contractOf, WORKFLOWS } from './testkit-calls.ts';
import { workflowsSection, yamlBlocks } from './testkit-docs.ts';

// What a consumer writes their call from and what silently drifts from the code without a check: the input tables of
// docs/workflows.md, the call examples in all documents, the "Docs" list in README and the finding codes. The order and
// defaults of the gates and sidecar tables are checked by docs-gates and docs-sidecar.

const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

// Sort order of both sides of a comparison: fits a string and a pair.
const byText = (a: unknown, b: unknown): number => String(a).localeCompare(String(b));

// Workflows that serve any canon: their inputs are named by the "Another canon" table.
const ANY_CANON = ['check.yml', 'sync.yml', 'renovate-post-sync.yml'];

// Cells of the rows of every table whose header starts with the column `first`; backticks removed.
const rowsOf = (text: string, first: string): string[][] =>
	[...text.matchAll(new RegExp(`^\\| ${first} .*\\n(?:\\|.*\\n?)+`, 'gm'))].flatMap(([table]) =>
		table
			.trimEnd()
			.split('\n')
			.slice(2)
			.map((row) =>
				row
					.split('|')
					.slice(1, -1)
					.map((cell) => cell.replaceAll('`', '').trim()),
			),
	);

function inputRows(section: string): string[][] {
	const rows = rowsOf(workflowsSection(section), 'Input');
	if (rows.length === 0) throw new Error(`docs/workflows.md: no input table in "${section}"`);
	return rows;
}

// How the table writes the default of an input.
function shown(spec: { required?: boolean; default?: unknown } | undefined): string {
	if (spec?.default === undefined) return spec?.required === true ? 'required' : 'no default';
	return spec.default === '' ? 'empty' : String(spec.default);
}

const contract = (workflow: string) => contractOf(`${WORKFLOWS}${workflow}`);

const declared = (workflow: string): [string, string][] =>
	Object.entries(contract(workflow).inputs)
		.map(([name, spec]): [string, string] => [name, shown(spec)])
		.toSorted(byText);

const pairs = (rows: string[][]): [string, string][] =>
	rows.map(([name = '', fallback = '']): [string, string] => [name, fallback]).toSorted(byText);

// Rows of the "Another canon" table: input, the workflows that take it, default.
const anyCanonRows = () =>
	inputRows('Another canon').map(([name = '', workflows = '', fallback = '']) => ({
		name,
		workflows: workflows.split(',').map((w) => w.trim()),
		fallback,
	}));

test('docs/workflows.md: input tables stand in the known sections', () => {
	const titles = read('docs/workflows.md')
		.split(/^## /m)
		.slice(1)
		.filter((section) => rowsOf(section, 'Input').length > 0)
		.map((section) => section.split('\n')[0]);
	// A new input table must not stay unchecked.
	expect(titles).toStrictEqual([
		'Another canon',
		'Check',
		'Gates',
		'Service containers',
		'Sync and rollout',
		'Renovate',
	]);
});

test('docs/workflows.md: the "Another canon" table names all workflows with such an input and its default', () => {
	const rows = anyCanonRows();
	expect(rows.map((row) => row.name).toSorted(byText)).toStrictEqual([
		'command',
		'config',
		'package',
		'registry-scope',
	]);
	for (const { name, workflows, fallback } of rows) {
		const taking = ANY_CANON.filter((w) => Object.hasOwn(contract(w).inputs, name));
		expect({ name, workflows: workflows.toSorted(byText) }).toStrictEqual({
			name,
			workflows: taking.toSorted(byText),
		});
		for (const workflow of workflows) {
			expect({ name, workflow, fallback }).toStrictEqual({
				name,
				workflow,
				fallback: shown(contract(workflow).inputs[name]),
			});
		}
	}
});

test('docs/workflows.md: check.yml inputs are the table of the "Check" section and the "Another canon" rows', () => {
	const shared = anyCanonRows()
		.filter((row) => row.workflows.includes('check.yml'))
		.map((row): [string, string] => [row.name, row.fallback]);
	expect([...pairs(inputRows('Check')), ...shared].toSorted(byText)).toStrictEqual(
		declared('check.yml'),
	);
});

test('docs/workflows.md: the sync.yml input table is exactly the workflow inputs with their defaults', () => {
	expect(pairs(inputRows('Sync and rollout'))).toStrictEqual(declared('sync.yml'));
});

test('docs/workflows.md: the renovate.yml table is its inputs with defaults and its secrets', () => {
	const rows = inputRows('Renovate');
	const isSecret = ([, , meaning = '']: string[]) => meaning.startsWith('secret:');
	expect(pairs(rows.filter((row) => !isSecret(row)))).toStrictEqual(declared('renovate.yml'));
	expect(
		rows
			.filter(isSecret)
			.map(([name]) => name)
			.toSorted(byText),
	).toStrictEqual(Object.keys(contract('renovate.yml').secrets).toSorted(byText));
});

const documents = (): string[] =>
	['README.md', 'GLOSSARY.md', 'docs/*.md', 'packages/*/README.md']
		.flatMap((pattern) => [...new Bun.Glob(pattern).scanSync(ROOT)])
		.toSorted(byText);

// Calls from a yaml block: a whole workflow or only its steps.
function blockCalls(document: string, block: string) {
	const parsed: unknown = parseYaml(block);
	return callsOf(
		document,
		Array.isArray(parsed) ? JSON.stringify({ jobs: { steps: { steps: parsed } } }) : block,
	);
}

test('call examples in documents meet the contracts of the workflows and actions and call them at v1', () => {
	const calls = documents().flatMap((document) =>
		yamlBlocks(read(document)).flatMap((block) => blockCalls(document, block)),
	);
	// An example that stopped being a call would otherwise silently drop out of the check.
	expect(
		calls.map((call) => `${call.from} ${call.target.split('/').slice(2).join('/')}`),
	).toStrictEqual([
		'docs/workflows.md check.yml',
		'docs/workflows.md sync.yml',
		'docs/workflows.md setup/action.yml',
		'docs/workflows.md setup/action.yml',
		'docs/workflows.md gates.yml',
		'docs/workflows.md sidecar/action.yml',
		'docs/workflows.md canon-github-release.yml',
		'docs/workflows.md renovate-post-sync.yml',
	]);
	for (const call of calls) {
		expect({
			target: call.target,
			ref: call.ref,
			problems: callProblems(call, contractOf(call.target)),
		}).toStrictEqual({ target: call.target, ref: 'v1', problems: [] });
	}
});

// The command, config file, workflow files and hook of the examples are those of a canon called `acme`. `stack` is the
// command of the author's canon: in these documents it stands only as the default of a workflow input.
const FORMER_EXAMPLE =
	/`stack(?: [^`]*)?`|command: stack(?![\w-])|(?:pnpm exec|npx|bunx) stack\b|\bstack (?:init|sync|check|sync-pr|peers-baseline|repo-rules|needs|--help|--version)\b|stack:post-sync|stack-(?:check|sync)\.yml|(?<![\w-])\.stack[.-]|\bstack\/v/;

const DEFAULT_ROW = /^\| `(?:command|config)` +\|/;

test('the examples call the canon acme', () => {
	const checked = [
		'docs/cli.md',
		'docs/rules.md',
		'docs/workflows.md',
		'docs/canon-author.md',
		'GLOSSARY.md',
	];
	const found = checked.flatMap((document) =>
		read(document)
			.split('\n')
			.flatMap((line, i) =>
				FORMER_EXAMPLE.test(line) && !(document === 'docs/workflows.md' && DEFAULT_ROW.test(line))
					? [`${document}:${i + 1}`]
					: [],
			),
	);
	expect(found).toStrictEqual([]);
	// The three documents with examples say whose command `acme` is.
	expect(
		checked
			.slice(0, 3)
			.filter((document) => !/`acme` stands for the command of your\s+canon/.test(read(document))),
	).toStrictEqual([]);
});

// A caller without `command` or `config` takes the defaults of the author's canon.
test('docs/workflows.md: the caller examples pass the command and config file of acme', () => {
	type Jobs = { jobs?: Record<string, { uses?: string; with?: Record<string, unknown> }> };
	const passed = yamlBlocks(read('docs/workflows.md')).flatMap((block) =>
		Object.values((parseYaml(block) as Jobs).jobs ?? {}).flatMap((job) => {
			const [, workflow] = /\/(check|renovate-post-sync)\.yml@/.exec(job.uses ?? '') ?? [];
			const { command, config } = job.with ?? {};
			return workflow === undefined ? [] : [{ workflow, command, config }];
		}),
	);
	expect(passed).toStrictEqual([
		{ workflow: 'check', command: 'acme', config: '.acme.jsonc' },
		// This workflow takes no `config`.
		{ workflow: 'renovate-post-sync', command: 'acme', config: undefined },
	]);
});

test('README: the "Docs" section links to every document', () => {
	const section = read('README.md').split('\n## Docs\n')[1]?.split('\n## ')[0] ?? '';
	const linked = [...section.matchAll(/\]\((?:\.\/)?([^)#]+)\)/g)].map((match) => match[1]);
	const needed = documents().filter((document) => document !== 'README.md');
	expect(needed).toContain('docs/cli.md');
	expect(needed.filter((document) => !linked.includes(document))).toStrictEqual([]);
});

test('finding codes in docs/cli.md and docs/rules.md are exactly the codes of findings.ts', () => {
	const union = read('packages/engine/src/findings.ts')
		.split('export type Finding =')[1]
		?.split('export type FindingCode')[0];
	const codes = [
		...new Set([...(union ?? '').matchAll(/'([a-z0-9]+(?:-[a-z0-9]+)+)'/g)].map((m) => m[1])),
	];
	const findings = read('docs/cli.md').split('\n### Findings\n')[1]?.split('\n### ')[0] ?? '';
	const inCell = (cell: string): string[] => cell.split(',').map((code) => code.trim());
	const table = rowsOf(findings, 'Code').flatMap(([cell = '']) => inCell(cell));
	// Two findings outside the canon are named not by the table but by a sentence under it.
	const prose = /^Two findings .*\n(?:.+\n)*/m.exec(findings)?.[0];
	const free = [...(prose ?? '').matchAll(/`([a-z]+-[a-z-]+)`/g)].map((m) => m[1]);
	const groups = rowsOf(read('docs/rules.md'), 'Code').flatMap(([cell = '']) => inCell(cell));
	for (const part of [codes, table, free, groups]) expect(part.length).toBeGreaterThan(0);
	expect([...table, ...free, ...groups].toSorted(byText)).toStrictEqual(codes.toSorted(byText));
});
