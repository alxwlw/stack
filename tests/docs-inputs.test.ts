import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { callProblems, callsOf, contractOf, WORKFLOWS } from './testkit-calls.ts';
import { workflowsSection, yamlBlocks } from './testkit-docs.ts';

// То, по чему потребитель пишет свой вызов и что без сверки расходится с кодом молча: таблицы входов
// docs/workflows.md, примеры вызовов во всех документах, список «Docs» в README и коды находок. Порядок и умолчания
// таблиц gates и sidecar держат docs-gates и docs-sidecar.

const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

// Порядок сравнения обеих сторон: годится и строке, и паре.
const byText = (a: unknown, b: unknown): number => String(a).localeCompare(String(b));

// Workflow, которые служат любому канону: их входы называет таблица «Another canon».
const ANY_CANON = ['check.yml', 'sync.yml', 'renovate-post-sync.yml'];

// Ячейки строк каждой таблицы, чья шапка начинается с колонки `first`; обратные апострофы сняты.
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
	if (rows.length === 0) throw new Error(`docs/workflows.md: нет таблицы входов в «${section}»`);
	return rows;
}

// Как таблица пишет умолчание входа.
function shown(spec: { required?: boolean; default?: unknown } | undefined): string {
	if (spec?.default === undefined) return spec?.required === true ? 'required' : 'нет умолчания';
	return spec.default === '' ? 'empty' : String(spec.default);
}

const contract = (workflow: string) => contractOf(`${WORKFLOWS}${workflow}`);

const declared = (workflow: string): [string, string][] =>
	Object.entries(contract(workflow).inputs)
		.map(([name, spec]): [string, string] => [name, shown(spec)])
		.toSorted(byText);

const pairs = (rows: string[][]): [string, string][] =>
	rows.map(([name = '', fallback = '']): [string, string] => [name, fallback]).toSorted(byText);

// Строки таблицы «Another canon»: вход, workflow, которые его берут, умолчание.
const anyCanonRows = () =>
	inputRows('Another canon').map(([name = '', workflows = '', fallback = '']) => ({
		name,
		workflows: workflows.split(',').map((w) => w.trim()),
		fallback,
	}));

test('docs/workflows.md: таблицы входов стоят в известных разделах', () => {
	const titles = read('docs/workflows.md')
		.split(/^## /m)
		.slice(1)
		.filter((section) => rowsOf(section, 'Input').length > 0)
		.map((section) => section.split('\n')[0]);
	// Новая таблица входов не должна остаться без сверки.
	expect(titles).toStrictEqual([
		'Another canon',
		'Check',
		'Gates',
		'Service containers',
		'Sync and rollout',
		'Renovate',
	]);
});

test('docs/workflows.md: таблица «Another canon» называет все workflow с таким входом и их умолчание', () => {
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

test('docs/workflows.md: входы check.yml — таблица раздела «Check» и строки «Another canon»', () => {
	const shared = anyCanonRows()
		.filter((row) => row.workflows.includes('check.yml'))
		.map((row): [string, string] => [row.name, row.fallback]);
	expect([...pairs(inputRows('Check')), ...shared].toSorted(byText)).toStrictEqual(
		declared('check.yml'),
	);
});

test('docs/workflows.md: таблица входов sync.yml — ровно входы workflow с их умолчаниями', () => {
	expect(pairs(inputRows('Sync and rollout'))).toStrictEqual(declared('sync.yml'));
});

test('docs/workflows.md: таблица renovate.yml — его входы с умолчаниями и его секреты', () => {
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

// Вызовы из блока yaml: целый workflow или одни его шаги.
function blockCalls(document: string, block: string) {
	const parsed: unknown = parseYaml(block);
	return callsOf(
		document,
		Array.isArray(parsed) ? JSON.stringify({ jobs: { steps: { steps: parsed } } }) : block,
	);
}

test('примеры вызовов в документах отвечают договорам workflow и actions и зовут их на v1', () => {
	const calls = documents().flatMap((document) =>
		yamlBlocks(read(document)).flatMap((block) => blockCalls(document, block)),
	);
	// Пример, переставший быть вызовом, иначе молча выпал бы из сверки.
	expect(
		calls.map((call) => `${call.from} ${call.target.split('/').slice(2).join('/')}`),
	).toStrictEqual([
		'docs/workflows.md check.yml',
		'docs/workflows.md sync.yml',
		'docs/workflows.md setup/action.yml',
		'docs/workflows.md setup/action.yml',
		'docs/workflows.md gates.yml',
		'docs/workflows.md sidecar/action.yml',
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

test('README: раздел «Docs» ссылается на каждый документ', () => {
	const section = read('README.md').split('\n## Docs\n')[1]?.split('\n## ')[0] ?? '';
	const linked = [...section.matchAll(/\]\((?:\.\/)?([^)#]+)\)/g)].map((match) => match[1]);
	const needed = documents().filter((document) => document !== 'README.md');
	expect(needed).toContain('docs/cli.md');
	expect(needed.filter((document) => !linked.includes(document))).toStrictEqual([]);
});

test('коды находок в docs/cli.md и docs/rules.md — ровно коды findings.ts', () => {
	const union = read('packages/engine/src/findings.ts')
		.split('export type Finding =')[1]
		?.split('export type FindingCode')[0];
	const codes = [
		...new Set([...(union ?? '').matchAll(/'([a-z0-9]+(?:-[a-z0-9]+)+)'/g)].map((m) => m[1])),
	];
	const findings = read('docs/cli.md').split('\n### Findings\n')[1]?.split('\n### ')[0] ?? '';
	const inCell = (cell: string): string[] => cell.split(',').map((code) => code.trim());
	const table = rowsOf(findings, 'Code').flatMap(([cell = '']) => inCell(cell));
	// Две находки вне канона названы не таблицей, а фразой под ней.
	const prose = /^Two findings .*\n(?:.+\n)*/m.exec(findings)?.[0];
	const free = [...(prose ?? '').matchAll(/`([a-z]+-[a-z-]+)`/g)].map((m) => m[1]);
	const groups = rowsOf(read('docs/rules.md'), 'Code').flatMap(([cell = '']) => inCell(cell));
	for (const part of [codes, table, free, groups]) expect(part.length).toBeGreaterThan(0);
	expect([...table, ...free, ...groups].toSorted(byText)).toStrictEqual(codes.toSorted(byText));
});
