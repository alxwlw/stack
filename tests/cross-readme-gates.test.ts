import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { canonFile } from '../packages/stack/src/testkit-owner.ts';
import { inputs, section } from './testkit-readme.ts';

// Пример вызова из раздела «Gates» README сверяется с канон-файлом вызова и входами самого workflow.

type Caller = {
	on?: { pull_request?: { types?: string[] }; push?: unknown };
	permissions?: unknown;
	concurrency?: unknown;
	jobs?: Record<string, { uses?: string; with?: Record<string, unknown> }>;
};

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
