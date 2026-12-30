import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { type OpenPr, type PublishOptions, stalePrs } from './sync-pr.ts';
import {
	botPr,
	fakeGitHub,
	git,
	gitRepo,
	isolateGitConfig,
	opts,
	PR_URL,
	put,
	run,
} from './testkit.ts';
import { ACME_SETTINGS } from './testkit-sources.ts';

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

describe('stalePrs', () => {
	test('only the bot PRs of its own base with a strictly lower version, in input order', () => {
		const prs: OpenPr[] = [
			botPr(1, '1.9.2'),
			botPr(2, '1.12.0'),
			botPr(3, '1.13.0'),
			botPr(4, '1.14.0'),
			botPr(5, '1.12.0', 'staging'),
			botPr(6, '1.12.0', 'main', 'alice'),
			{ ...botPr(7, '1.12.0'), head: 'stack/v1.12' },
			{ ...botPr(8, '1.12.0'), head: 'stack/v1.12.0-fix' },
			{ ...botPr(9, '1.12.0'), head: 'renovate/x' },
		];
		const stale = stalePrs(prs, {
			command: 'stack',
			version: '1.13.0',
			base: 'main',
			bot: 'acme-bot[bot]',
		});
		expect(stale.map((p) => p.number)).toStrictEqual([1, 2]);
		expect(stale).toHaveLength(2);
	});

	test('branches of another command do not fall under the rule', () => {
		const prs: OpenPr[] = [botPr(1, '1.0.0'), { ...botPr(2, '1.0.0'), head: 'acme/v1.0.0' }];
		const stale = stalePrs(prs, {
			command: 'acme',
			version: '1.13.0',
			base: 'main',
			bot: 'acme-bot[bot]',
		});
		expect(stale.map((p) => p.number)).toStrictEqual([2]);
	});

	test('a bot PR of its own base without a branch field does not fall under the rule', () => {
		const broken = {
			number: 1,
			url: prUrl(1),
			base: 'main',
			author: 'acme-bot[bot]',
		} as unknown as OpenPr;
		expect(
			stalePrs([broken], {
				command: 'stack',
				version: '1.13.0',
				base: 'main',
				bot: 'acme-bot[bot]',
			}),
		).toEqual([]);
	});
});

describe('publishChanges: stale sync-PRs', () => {
	const opts13 = (dir: string, over: Partial<PublishOptions> = {}) =>
		opts(dir, { version: '1.13.0', ...over });

	test('the acme command: branch acme/v…, the bot PR from branch stack/v1.0.0 stays open', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		pushBranch(dir, 'stack/v1.0.0');
		pushBranch(dir, 'acme/v1.0.0');
		const { github, open, closed } = fakeGitHub({}, [
			botPr(11, '1.0.0'),
			{ ...botPr(12, '1.0.0'), head: 'acme/v1.0.0' },
		]);
		const r = await run(opts13(dir, { command: 'acme' }), github);
		expect(r.code, r.err.join('\n')).toBe(0);
		expect(r.out[0]).toBe('pushed acme/v1.13.0');
		expect(closed.map(([n]) => n)).toStrictEqual([12]);
		expect(open.map((p) => p.head)).toStrictEqual(['stack/v1.0.0', 'acme/v1.13.0']);
		expect(remoteHeads(remote)).toContain('refs/heads/stack/v1.0.0\n');
		expect(remoteHeads(remote)).not.toContain('refs/heads/acme/v1.0.0\n');
	});

	test('the acme command with nothing to commit: the bot PR from branch acme/v1.0.0 is closed', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		pushBranch(dir, 'acme/v1.0.0');
		const { github, open, closed } = fakeGitHub({}, [
			{ ...botPr(21, '1.0.0'), head: 'acme/v1.0.0' },
		]);
		const r = await run(opts13(dir, { command: 'acme' }), github);
		expect(r.code, r.err.join('\n')).toBe(0);
		expect(r.out[0]).toBe('canon already applied, nothing to commit');
		expect(closed.map(([n]) => n)).toStrictEqual([21]);
		expect(open).toStrictEqual([]);
		expect(remoteHeads(remote)).not.toContain('refs/heads/acme/v1.0.0\n');
	});

	test('a rerun of the same version closes nothing', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const list = [
			botPr(11, '1.12.0'),
			botPr(12, '1.14.0'),
			botPr(13, '1.10.0', 'staging'),
			botPr(14, '1.10.0', 'main', 'alice'),
			{ ...botPr(15, '1.10.0'), head: 'stack/v1.13.0-fix' },
		];
		for (const pr of list) pushBranch(dir, pr.head);
		const fake = fakeGitHub({}, list);
		await run(opts13(dir), fake.github);
		expect(fake.closed).toHaveLength(1);

		const clone = mkdtempSync(join(tmpdir(), 'stack-clone-'));
		git(clone, 'clone', remote, '.');
		put(clone, 'c.txt', 'c');
		git(clone, 'add', 'c.txt');
		git(clone, 'commit', '-m', 'base moved');
		git(clone, 'push', 'origin', 'main');
		put(clone, 'b.txt', 'b');
		const r = await run(opts13(clone), fake.github);

		expect(fake.closed).toHaveLength(1);
		expect(fake.created).toHaveLength(1);
		expect(r.out.at(-1)).toBe(`updated PR ${PR_URL}`);
	});

	test('a rollout of an old version does not close a newer PR', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		for (const v of ['1.13.0', '1.11.0']) pushBranch(dir, `stack/v${v}`);
		const { github, closed } = fakeGitHub({}, [botPr(20, '1.13.0'), botPr(19, '1.11.0')]);
		const r = await run(opts(dir, { version: '1.12.0' }), github);
		expect(r.code).toBe(0);
		expect(closed.map(([n]) => n)).toEqual([19]);
		expect(remoteHeads(remote)).toContain('refs/heads/stack/v1.13.0\n');
		expect(remoteHeads(remote)).not.toContain('refs/heads/stack/v1.11.0\n');
	});

	test('nothing to commit: the closing comment follows the canon settings', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		pushBranch(dir, 'stack/v1.12.0');
		const { github, closed } = fakeGitHub({}, [botPr(11, '1.12.0')]);
		const r = await run(opts13(dir), github, ACME_SETTINGS.syncPr);
		expect(r.code).toBe(0);
		expect(closed).toStrictEqual([[11, 'Canon 1.13.0 is already in main.']]);
	});

	test('--base staging: stale ones are looked for on staging, defaultBranch is not called', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		pushBranch(dir, 'stack/v1.12.0');
		pushBranch(dir, 'stack/v1.11.0');
		const { github, calls, closed, created } = fakeGitHub({}, [
			botPr(13, '1.12.0', 'staging'),
			botPr(11, '1.11.0', 'main'),
		]);
		const r = await run(opts13(dir, { base: 'staging' }), github);
		expect(r.code).toBe(0);
		expect(closed.map(([n]) => n)).toEqual([13]);
		expect(created[0]?.base).toBe('staging');
		expect(calls).not.toContain('defaultBranch');
	});

	test('a branch with an open PR of another base is not deleted', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		pushBranch(dir, 'stack/v1.12.0');
		const { github, closed, open } = fakeGitHub({}, [
			botPr(11, '1.12.0', 'main'),
			botPr(13, '1.12.0', 'staging'),
		]);
		const r = await run(opts13(dir), github);
		expect(r.code).toBe(0);
		expect(closed.map(([n]) => n)).toEqual([11]);
		expect(open.map((p) => p.number)).toContain(13);
		expect(remoteHeads(remote)).toContain('refs/heads/stack/v1.12.0\n');
		expect(r.out.at(-1)).toBe(
			`closed PR ${prUrl(11)} (stack/v1.12.0 kept: ${prUrl(13)} is open on it)`,
		);
	});

	test('the close failed: code 1, the reason and the PR are named, the PR of the run is already open', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		pushBranch(dir, 'stack/v1.12.0');
		pushBranch(dir, 'stack/v1.11.0');
		const { github, created, closed } = fakeGitHub(
			{
				closePr: async () => {
					throw new Error('boom');
				},
			},
			[botPr(11, '1.12.0'), botPr(10, '1.11.0')],
		);
		const r = await run(opts13(dir), github);
		expect(r.code).toBe(1);
		expect(r.err).toEqual([`sync-pr: closing PR ${prUrl(11)} failed: boom`]);
		expect(created).toHaveLength(1);
		expect(closed).toEqual([]);
		expect(remoteHeads(remote)).toContain('refs/heads/stack/v1.12.0\n');
		expect(remoteHeads(remote)).toContain('refs/heads/stack/v1.11.0\n');
	});

	test('the branch is not in the remote: code 1, git push --delete is named', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const { github } = fakeGitHub({}, [botPr(11, '1.12.0')]);
		const r = await run(opts13(dir), github);
		expect(r.code).toBe(1);
		expect(r.err[0]).toStartWith('sync-pr: git push --delete stack/v1.12.0 failed:');
	});

	test('the default branch was not found: code 1, nothing is pushed', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const { github } = fakeGitHub({
			defaultBranch: async () => {
				throw new Error('boom');
			},
		});
		const r = await run(opts13(dir), github);
		expect(r.code).toBe(1);
		expect(r.err).toEqual(['sync-pr: default branch lookup failed: boom']);
		expect(remoteHeads(remote)).not.toContain('stack/v1.13.0');
	});

	test('nothing to commit, the PR list was not received: code 1, nothing is closed', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		const { github, closed } = fakeGitHub({
			openPrs: async () => {
				throw new Error('boom');
			},
		});
		const r = await run(opts13(dir), github);
		expect(r.code).toBe(1);
		expect(r.err).toEqual(['sync-pr: listing open PRs failed: boom']);
		expect(r.out).toEqual(['canon already applied, nothing to commit']);
		expect(closed).toEqual([]);
	});

	test('the closing comment follows the canon settings', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		pushBranch(dir, 'stack/v1.12.0');
		const own = botPr(30, '1.13.0', 'main', 'alice');
		const { github, closed } = fakeGitHub({}, [own, botPr(11, '1.12.0')]);
		const r = await run(opts13(dir), github, ACME_SETTINGS.syncPr);
		expect(r.code).toBe(0);
		expect(closed).toStrictEqual([[11, `Superseded by ${own.url} (1.13.0).`]]);
	});
});
