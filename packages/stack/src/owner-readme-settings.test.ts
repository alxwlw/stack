import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../../engine/src/testkit.ts';
import { WORKFLOW_FILE } from '../../engine/src/toolchain-pins.ts';
import { OWNER_SOURCE } from './testkit-owner.ts';

// Настройка потребителя — `vars.*` и `secrets.*` канонных workflow и reusable workflow, которые они зовут.
// Таблица README перечисляет их руками, поэтому сверяется в обе стороны.

type Workflow = {
	on?: { workflow_call?: { secrets?: Record<string, unknown> } | null } | string | string[] | null;
	jobs?: Record<string, { uses?: string }>;
};

const REUSABLE = /^alxwlw\/stack\/\.github\/workflows\/([\w.-]+\.ya?ml)@/;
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

const CANON = OWNER_SOURCE.entries.filter((e) => WORKFLOW_FILE.test(e.dest)).map((e) => e.content);

const CALLED = [
	...new Set(
		CANON.flatMap((text) =>
			Object.values((parseYaml(text) as Workflow).jobs ?? {}).flatMap((job) => {
				const file = REUSABLE.exec(job.uses ?? '')?.[1];
				return file == null ? [] : [file];
			}),
		),
	),
].toSorted();

// Строки таблицы раздела «Variables and secrets»: вид из второй ячейки, по записи на каждую часть первой
// ячейки между запятыми, в обратных кавычках она или нет; пустая ячейка даёт запись с пустым именем.
// Повторы не схлопываются: имя, названное в таблице дважды, — расхождение.
function readmeSettings(): string[] {
	const section = readFileSync(join(ROOT, 'README.md'), 'utf8')
		.split('\n### Variables and secrets\n')[1]
		?.split(/\n##/)[0];
	if (section === undefined) throw new Error('README: нет раздела «Variables and secrets»');
	const rows = section.split('\n').filter((line) => line.startsWith('|'));
	return rows
		.slice(2)
		.flatMap((row) => {
			const [, names = '', kind = ''] = row.split('|').map((cell) => cell.trim());
			return names
				.split(',')
				.map((part) => `${kind.replace(/s$/, '')} ${part.replaceAll('`', '').trim()}`);
		})
		.toSorted();
}

test('README: таблица «Variables and secrets» называет ровно то, что читают канонные и reusable workflow', () => {
	const reusable = CALLED.map((file) =>
		readFileSync(join(ROOT, '.github/workflows', file), 'utf8'),
	);
	const read = [...new Set([...CANON, ...reusable].flatMap(settingsOf))].toSorted();
	expect(readmeSettings()).toStrictEqual(read);
});

test('обход видит три reusable workflow', () => {
	expect(CALLED).toStrictEqual(['check.yml', 'renovate.yml', 'sync.yml']);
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
