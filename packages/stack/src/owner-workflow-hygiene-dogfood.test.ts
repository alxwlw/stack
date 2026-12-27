import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { readCanonSource } from '@alxwlw/stack-engine/internal/canon.ts';
import { protoBin, runTool } from '@alxwlw/stack-engine/internal/testkit.ts';
import { PR_CANCEL_CONCURRENCY as EXPECTED } from '@alxwlw/stack-engine/internal/testkit-step.ts';
import { WORKFLOW_FILE } from '@alxwlw/stack-engine/internal/toolchain-pins.ts';
import { checkWorkflowHygiene } from '@alxwlw/stack-engine/internal/workflow-hygiene.ts';
import { afterAll, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { OWNER_CANON } from './testkit-owner.ts';

// Гигиена канон-файлов workflow (permissions, concurrency, timeout-minutes) и то, что их принимает actionlint.
// Согласованность их вызовов с reusable workflow стека — в tests/.

const WORKFLOWS = '.github/workflows/';

type Workflow = { permissions?: unknown; concurrency?: unknown };

const canonEntries = readCanonSource(OWNER_CANON).entries.filter((e) => WORKFLOW_FILE.test(e.dest));

describe('канонные workflow проходят гигиену', () => {
	test('их пять', () => {
		expect(canonEntries.map((e) => e.src).toSorted()).toEqual([
			'files/workflow-renovate-post-sync.yml',
			'files/workflow-renovate.yml',
			'files/workflow-stack-check-infra.yml',
			'files/workflow-stack-check.yml',
			'files/workflow-stack-sync.yml',
		]);
	});
	test.each(canonEntries.map((e) => [e.src, e] as const))('%s', (_src, e) => {
		expect(checkWorkflowHygiene(new Map([[e.dest, e.content]]))).toEqual([]);
	});
});

test('все пять канонных workflow объявляют permissions ровно contents: read', () => {
	expect(canonEntries.length).toBe(5);
	for (const e of canonEntries) {
		expect({
			src: e.src,
			permissions: (parseYaml(e.content) as Workflow).permissions,
		}).toStrictEqual({
			src: e.src,
			permissions: { contents: 'read' },
		});
	}
});

describe('stack-check и ci.yml: PR отменяет, push — нет', () => {
	test.each(
		canonEntries
			.filter((e) => e.dest === `${WORKFLOWS}stack-check.yml`)
			.map((e) => [e.src, e.content] as const),
	)('%s', (_src, content) => {
		expect((parseYaml(content) as Workflow).concurrency).toStrictEqual(EXPECTED);
	});
});

describe('actionlint принимает канонные workflow', () => {
	const dirs: string[] = [];
	afterAll(() => {
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});
	test('каждый файл под своим dest, второй stack-check — под другим именем', () => {
		const dir = mkdtempSync(join(tmpdir(), 'stack-dogfood-'));
		dirs.push(dir);
		mkdirSync(join(dir, WORKFLOWS), { recursive: true });
		const names = canonEntries.map((e) =>
			e.src === 'files/workflow-stack-check-infra.yml' ? 'stack-check-infra.yml' : basename(e.dest),
		);
		expect(new Set(names).size).toBe(canonEntries.length);
		for (const [i, e] of canonEntries.entries()) {
			writeFileSync(join(dir, WORKFLOWS, names[i] ?? ''), e.content);
		}
		const files = names.map((n) => `${WORKFLOWS}${n}`);
		const r = runTool(protoBin('actionlint'), ['-no-color', ...files], dir);
		expect({ status: r.status, stdout: r.stdout }, r.ctx).toEqual({ status: 0, stdout: '' });
	}, 30_000);
});
