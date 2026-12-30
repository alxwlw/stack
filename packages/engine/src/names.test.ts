import { describe, expect, test } from 'bun:test';

import {
	COMMAND_NAME,
	postSyncScript,
	syncBranch,
	syncBranchVersion,
	syncWorkflow,
} from './names.ts';

test.each(['stack', 'acme', 'my-canon2'])('COMMAND_NAME: %j is valid', (name) => {
	expect(COMMAND_NAME.test(name)).toBe(true);
});

test.each(['', '1acme', 'Acme', 'a..b', 'a.lock', 'a_b', '-a', 'a-', 'a--b', 'a b', 'a/b'])(
	'COMMAND_NAME: %j is not valid',
	(name) => {
		expect(COMMAND_NAME.test(name)).toBe(false);
	},
);

describe('names from the command', () => {
	test('branch, script and workflow', () => {
		expect(syncBranch('acme', '1.2.3')).toBe('acme/v1.2.3');
		expect(postSyncScript('acme')).toBe('acme:post-sync');
		expect(syncWorkflow('acme')).toBe('acme-sync.yml');
	});

	test("the version of a branch of the canon's own command", () => {
		expect(syncBranchVersion('acme', 'acme/v1.2.3')).toBe('1.2.3');
		expect(syncBranchVersion('acme', 'acme/v10.20.30')).toBe('10.20.30');
	});

	test.each([
		'stack/v1.2.3',
		// A foreign command as long as acme: without the prefix comparison the slice would give a version.
		'beta/v1.2.3',
		'acme/v1.2',
		'acme/v1.2.3-rc.1',
		'x-acme/v1.2.3',
		'acme/1.2.3',
		'acme/v1.2.3/x',
		'acme/vv1.2.3',
	])('%j is not a sync-PR branch of the command acme', (head) => {
		expect(syncBranchVersion('acme', head)).toBeUndefined();
	});
});
