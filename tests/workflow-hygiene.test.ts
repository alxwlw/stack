import { describe, expect, test } from 'bun:test';

import { PR_CANCEL_CONCURRENCY as EXPECTED } from '../packages/engine/src/testkit-step.ts';
import { checkWorkflowHygiene } from '../packages/engine/src/workflow-hygiene.ts';
import { excess, ownWorkflow as ownWf, ownWorkflows, permissionRequests } from './testkit-calls.ts';

// Гигиена своих workflow (permissions, concurrency, timeout-minutes) и права reusable workflow. Права вызываемого
// против прав вызывающего — в cross-workflow-calls.test.ts.

const own = ownWorkflows();

test('workflow самого stack проходят гигиену', () => {
	expect(own.size).toBeGreaterThanOrEqual(7);
	expect(checkWorkflowHygiene(own)).toEqual([]);
});

describe('excess: уровни прав', () => {
	test('{} — none, read-all — read, write-all — write', () => {
		expect(excess({}, { contents: 'read' })).toEqual(['contents']);
		expect(excess('read-all', { contents: 'read' })).toEqual([]);
		expect(excess('read-all', { contents: 'write' })).toEqual(['contents']);
		expect(excess('write-all', { 'id-token': 'write', contents: 'read' })).toEqual([]);
		expect(excess('write-all', 'read-all')).toEqual([]);
		expect(excess({ contents: 'write' }, 'read-all')).toContain('actions');
		expect(excess({ contents: 'read' }, 'write-all')).toContain('contents');
		expect(excess({ contents: 'read' }, { contents: 'none' })).toEqual([]);
	});

	test('пустые permissions: у вызывающего нет ничего, в read-all — все четырнадцать прав', () => {
		expect(excess(null, { contents: 'read' })).toStrictEqual(['contents']);
		expect(excess({}, 'read-all')).toHaveLength(14);
		// none не просит ничего.
		expect(excess({}, { packages: 'none' })).toStrictEqual([]);
	});
});

test('permissionRequests: верхние permissions workflow; джобы без своих прав в список не входят', () => {
	expect(permissionRequests('canon-publish.yml')).toStrictEqual([
		{ contents: 'read', 'id-token': 'write' },
	]);
	// Права джоба идут за верхними.
	expect(permissionRequests('publish.yml')).toStrictEqual([
		{ contents: 'read' },
		{ contents: 'read', 'id-token': 'write' },
	]);
});

test.each(['check.yml', 'sync.yml', 'renovate.yml', 'gates.yml', 'renovate-post-sync.yml'])(
	'права %s — в пределах ограниченной политики по умолчанию',
	(callee) => {
		// Копия канона без `permissions` у потребителя, пока sync-PR не смержен, а `v1` уже перенесён,
		// получает политику по умолчанию: contents: read и packages: read.
		const policy = { contents: 'read', packages: 'read' };
		const reqs = permissionRequests(callee);
		expect(reqs.length).toBeGreaterThan(0);
		for (const request of reqs) expect(excess(policy, request)).toEqual([]);
	},
);

describe('stack-check и ci.yml: PR отменяет, push — нет', () => {
	test('ci.yml', () => {
		expect(ownWf('ci.yml').concurrency).toStrictEqual(EXPECTED);
	});
});
