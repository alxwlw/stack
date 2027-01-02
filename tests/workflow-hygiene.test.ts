import { describe, expect, test } from 'bun:test';

import { PR_CANCEL_CONCURRENCY as EXPECTED } from '../packages/engine/src/testkit-step.ts';
import { checkWorkflowHygiene } from '../packages/engine/src/workflow-hygiene.ts';
import { excess, ownWorkflow as ownWf, ownWorkflows, permissionRequests } from './testkit-calls.ts';

// Hygiene of the repository's own workflows (permissions, concurrency, timeout-minutes) and permissions of reusable workflows. Callee
// permissions against caller permissions are in workflow-calls.test.ts.

const own = ownWorkflows();

test('the workflows of this repository pass hygiene', () => {
	expect(own.size).toBeGreaterThanOrEqual(7);
	expect(checkWorkflowHygiene(own)).toEqual([]);
});

describe('excess: permission levels', () => {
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

	test('empty permissions: the caller has nothing, read-all holds all fourteen permissions', () => {
		expect(excess(null, { contents: 'read' })).toStrictEqual(['contents']);
		expect(excess({}, 'read-all')).toHaveLength(14);
		// none asks for nothing.
		expect(excess({}, { packages: 'none' })).toStrictEqual([]);
	});
});

test('permissionRequests: the top-level permissions of the workflow; jobs without their own are not listed', () => {
	expect(permissionRequests('canon-publish.yml')).toStrictEqual([
		{ contents: 'read', 'id-token': 'write' },
	]);
	// The job permissions follow the top-level ones.
	expect(permissionRequests('publish.yml')).toStrictEqual([
		{ contents: 'read' },
		{ contents: 'read', 'id-token': 'write' },
	]);
});

test.each(['check.yml', 'sync.yml', 'renovate.yml', 'gates.yml', 'renovate-post-sync.yml'])(
	'permissions of %s fit within the restricted default policy',
	(callee) => {
		// A canon copy without `permissions` in a consumer, while the sync-PR is not merged and `v1` is already moved,
		// gets the default policy: contents: read and packages: read.
		const policy = { contents: 'read', packages: 'read' };
		const reqs = permissionRequests(callee);
		expect(reqs.length).toBeGreaterThan(0);
		for (const request of reqs) expect(excess(policy, request)).toEqual([]);
	},
);

describe('stack-check and ci.yml: a PR cancels, a push does not', () => {
	test('ci.yml', () => {
		expect(ownWf('ci.yml').concurrency).toStrictEqual(EXPECTED);
	});
});
