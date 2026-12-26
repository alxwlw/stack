import { describe, expect, test } from 'bun:test';

import {
	COMMAND_NAME,
	postSyncScript,
	syncBranch,
	syncBranchVersion,
	syncWorkflow,
} from './names.ts';

test.each(['stack', 'acme', 'my-canon2'])('COMMAND_NAME: %j — подходит', (name) => {
	expect(COMMAND_NAME.test(name)).toBe(true);
});

test.each(['', '1acme', 'Acme', 'a..b', 'a.lock', 'a_b', '-a', 'a-', 'a--b', 'a b', 'a/b'])(
	'COMMAND_NAME: %j — не подходит',
	(name) => {
		expect(COMMAND_NAME.test(name)).toBe(false);
	},
);

describe('имена из команды', () => {
	test('ветка, скрипт и workflow', () => {
		expect(syncBranch('acme', '1.2.3')).toBe('acme/v1.2.3');
		expect(postSyncScript('acme')).toBe('acme:post-sync');
		expect(syncWorkflow('acme')).toBe('acme-sync.yml');
	});

	test('версия ветки своей команды', () => {
		expect(syncBranchVersion('acme', 'acme/v1.2.3')).toBe('1.2.3');
		expect(syncBranchVersion('acme', 'acme/v10.20.30')).toBe('10.20.30');
	});

	test.each([
		'stack/v1.2.3',
		// Чужая команда той же длины, что и acme: без сравнения префикса срез дал бы версию.
		'beta/v1.2.3',
		'acme/v1.2',
		'acme/v1.2.3-rc.1',
		'x-acme/v1.2.3',
		'acme/1.2.3',
		'acme/v1.2.3/x',
		'acme/vv1.2.3',
	])('%j — не ветка sync-PR команды acme', (head) => {
		expect(syncBranchVersion('acme', head)).toBeUndefined();
	});
});
