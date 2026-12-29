import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { contractOf, declaresWorkflowCall, ownWorkflows } from './testkit-calls.ts';
import { workflowsSection } from './testkit-docs.ts';

// Две таблицы раздела «Variables and secrets»: что reusable workflow сами берут из настроек (`vars.*` и
// `secrets.*`, не объявленные их `workflow_call`) и какие секреты им передаёт вызывающий. Обе перечисляются
// руками, поэтому сверяются в обе стороны. Имена, которые читают только файлы канона, здесь не называются.

type Workflow = {
	on?: { workflow_call?: { secrets?: Record<string, unknown> } | null } | string | string[] | null;
};

const SETTING = /\b(vars|secrets)(?:\.([A-Za-z_][\w-]*)|\['([^']+)'\])/g;

// Имена ищутся в разобранном YAML: комментарии в него не попадают. JSON.stringify пишет перевод строки
// как `\n`, и без замены буква `n` склеилась бы с `secrets` в начале следующей строки.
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

// Reusable workflow репозитория: пути от корня.
const reusableWorkflows = (): string[] =>
	[...ownWorkflows()]
		.filter(([, text]) => declaresWorkflowCall((parseYaml(text) as Workflow).on))
		.map(([path]) => path);

// Ячейки строк той таблицы раздела, чья шапка начинается с колонки `first`.
function rows(first: string): string[][] {
	const table = new RegExp(`^\\| ${first} .*\\n(?:\\|.*\\n?)+`, 'm').exec(
		workflowsSection('Variables and secrets'),
	)?.[0];
	if (table === undefined) throw new Error(`docs/workflows.md: нет таблицы «${first}»`);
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

test('docs/workflows.md: первая таблица «Variables and secrets» называет ровно то, что reusable workflow читают из настроек', () => {
	const read = [
		...new Set(
			reusableWorkflows().flatMap((path) => settingsOf(readFileSync(join(ROOT, path), 'utf8'))),
		),
	].toSorted();
	// Повторы не схлопываются: имя, названное дважды, — расхождение.
	const named = rows('Name')
		.map(([name = '', kind = '']) => `${kind} ${name}`)
		.toSorted();
	expect(named).toStrictEqual(read);
});

test('docs/workflows.md: вторая таблица называет ровно секреты, которые передаёт вызывающий, и их workflow', () => {
	const takers = new Map<string, string[]>();
	for (const path of reusableWorkflows()) {
		for (const secret of Object.keys(contractOf(path).secrets)) {
			takers.set(secret, [...(takers.get(secret) ?? []), basename(path)]);
		}
	}
	// Сломанный обход дал бы пустую карту, и пустая таблица прошла бы.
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

test('обход видит восемь reusable workflow', () => {
	expect(reusableWorkflows()).toStrictEqual(
		[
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

test('`settingsOf`: комментарий и секрет вызова — не настройки', () => {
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
		'      # secrets.E только в комментарии',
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
