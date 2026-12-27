import type { PublishOptions } from '@alxwlw/stack-engine/internal/sync-pr.ts';
import {
	botPr,
	fakeGitHub,
	git,
	gitRepo,
	isolateGitConfig,
	opts,
	PR_URL,
	put,
} from '@alxwlw/stack-engine/internal/testkit.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { publishOwner } from './testkit-owner-acceptance.ts';

let restore: () => void;
beforeAll(() => {
	restore = isolateGitConfig();
});
afterAll(() => restore());

const pushBranch = (dir: string, branch: string): void => {
	git(dir, 'push', 'origin', `main:refs/heads/${branch}`);
};
const remoteHeads = (dir: string): string =>
	git(dir, 'for-each-ref', '--format=%(refname)', 'refs/heads');
const prUrl = (n: number): string => `https://github.com/acme/app/pull/${n}`;

// Тексты закрытия устаревших sync-PR канона владельца: буквально, как их видит потребитель.
describe('publishChanges: устаревшие sync-PR', () => {
	const opts13 = (dir: string, over: Partial<PublishOptions> = {}) =>
		opts(dir, { version: '1.13.0', ...over });
	const replaced = (n: number): [number, string] => [n, `Заменён ${PR_URL} — канон 1.13.0.`];

	test('sync-PR 1.13.0 закрывает PR бота 1.12.0, 1.11.0 и 1.9.2; PR не бота, другой базы, новее и не той ветки не трогает', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const list = [
			botPr(11, '1.12.0'),
			botPr(10, '1.11.0'),
			botPr(9, '1.9.2'),
			botPr(12, '1.14.0'),
			botPr(13, '1.10.0', 'staging'),
			botPr(14, '1.10.0', 'main', 'alice'),
			{ ...botPr(15, '1.10.0'), head: 'stack/v1.13.0-fix' },
		];
		for (const pr of list) pushBranch(dir, pr.head);
		const { github, closed } = fakeGitHub({}, list);
		const r = await publishOwner(opts13(dir), github);
		expect(r.code).toBe(0);
		expect(closed).toEqual([replaced(11), replaced(10), replaced(9)]);
		const heads = remoteHeads(remote);
		for (const gone of ['stack/v1.12.0', 'stack/v1.11.0', 'stack/v1.9.2']) {
			expect(heads).not.toContain(`refs/heads/${gone}\n`);
		}
		for (const kept of ['stack/v1.14.0', 'stack/v1.10.0', 'stack/v1.13.0-fix']) {
			expect(heads).toContain(`refs/heads/${kept}\n`);
		}
		expect(r.out).toEqual([
			'pushed stack/v1.13.0',
			`opened PR ${PR_URL}`,
			`closed PR ${prUrl(11)} (stack/v1.12.0)`,
			`closed PR ${prUrl(10)} (stack/v1.11.0)`,
			`closed PR ${prUrl(9)} (stack/v1.9.2)`,
		]);
	});

	test('коммитить нечего — PR старших версий закрываются, бот не ищется', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		pushBranch(dir, 'stack/v1.12.0');
		const { github, calls, closed } = fakeGitHub({}, [botPr(11, '1.12.0')]);
		const r = await publishOwner(opts13(dir), github);
		expect(r.code).toBe(0);
		expect(calls).toEqual(['defaultBranch', 'openPrs', 'closePr']);
		expect(closed).toEqual([[11, 'Канон 1.13.0 уже в `main` — этот PR устарел.']]);
		expect(r.out).toEqual([
			'canon already applied, nothing to commit',
			`closed PR ${prUrl(11)} (stack/v1.12.0)`,
		]);
		expect(remoteHeads(remote)).not.toContain('stack/v1.12.0');
		expect(remoteHeads(remote)).not.toContain('stack/v1.13.0');
	});

	test('PR человека на той же паре head+base — свой: переиспользован, комментарий ссылается на него', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		pushBranch(dir, 'stack/v1.12.0');
		const own = botPr(30, '1.13.0', 'main', 'alice');
		const { github, created, closed } = fakeGitHub({}, [own, botPr(11, '1.12.0')]);
		const r = await publishOwner(opts13(dir), github);
		expect(r.code).toBe(0);
		expect(created).toEqual([]);
		expect(r.out).toContain(`updated PR ${own.url}`);
		expect(closed).toEqual([[11, `Заменён ${own.url} — канон 1.13.0.`]]);
	});

	test('PR на ту же ветку в другую базу — не свой: PR в базу запуска создаётся', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		pushBranch(dir, 'stack/v1.12.0');
		const { github, created, closed } = fakeGitHub({}, [
			botPr(30, '1.13.0', 'staging'),
			botPr(11, '1.12.0'),
		]);
		const r = await publishOwner(opts13(dir), github);
		expect(r.code).toBe(0);
		expect(created[0]?.base).toBe('main');
		expect(closed).toEqual([replaced(11)]);
	});
});
