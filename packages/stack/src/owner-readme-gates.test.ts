import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT } from '@alxwlw/stack-engine/internal/testkit.ts';
import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { canonFile } from './testkit-owner.ts';

// Раздел «Gates» README — то, по чему потребитель пишет свой вызов gates.yml: таблица входов и пример
// сверяются с самим workflow и с канон-файлом вызова.

type Caller = {
	on?: { pull_request?: { types?: string[] }; push?: unknown };
	permissions?: unknown;
	concurrency?: unknown;
	jobs?: Record<string, { uses?: string; with?: Record<string, unknown> }>;
};

const inputs = (): Record<string, { default?: unknown }> =>
	(
		parseYaml(readFileSync(join(ROOT, '.github/workflows/gates.yml'), 'utf8')) as {
			on: { workflow_call: { inputs: Record<string, { default?: unknown }> } };
		}
	).on.workflow_call.inputs;

function section(): string {
	const found = readFileSync(join(ROOT, 'README.md'), 'utf8')
		.split('\n### Gates\n')[1]
		?.split(/\n##/)[0];
	if (found === undefined) throw new Error('README: нет раздела «Gates»');
	return found;
}

test('README: таблица входов gates.yml — ровно входы workflow, по порядку, с их умолчаниями', () => {
	const rows = section()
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

test('README: пример вызова gates.yml — рабочий', () => {
	const blocks = [...section().matchAll(/^```yaml\n([\s\S]*?)^```$/gm)];
	expect(blocks).toHaveLength(1);
	const caller = parseYaml(blocks[0]?.[1] ?? '') as Caller;
	// Без ready_for_review PR, выведенный из черновика, не получил бы ни одного прогона.
	expect(caller.on?.pull_request?.types).toStrictEqual([
		'opened',
		'synchronize',
		'reopened',
		'ready_for_review',
	]);
	expect(caller.on?.push).toStrictEqual({ branches: ['main'] });
	expect(caller.permissions).toStrictEqual({ contents: 'read' });
	const canon = parseYaml(canonFile('.github/workflows/stack-check.yml')) as Caller;
	expect(canon.concurrency).toBeDefined();
	expect(caller.concurrency).toStrictEqual(canon.concurrency);
	const jobs = Object.values(caller.jobs ?? {});
	expect(jobs.map((job) => job.uses)).toStrictEqual([
		'alxwlw/stack/.github/workflows/gates.yml@v1',
	]);
	const passed = Object.keys(jobs[0]?.with ?? {});
	expect(passed.length).toBeGreaterThan(0);
	expect(passed.filter((key) => !Object.hasOwn(inputs(), key))).toStrictEqual([]);
});
