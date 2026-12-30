import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { expect, test } from 'bun:test';

import { type Exec, ghGitHub, spawnExec } from './gh.ts';

const REPO = '/work/repo';
type Call = [string, readonly string[], string | undefined];
type Result = { status: number | null; stdout: string; stderr: string; signal?: string | null };

// A fake Exec: records calls and returns the given result.
function fake(result: Partial<Result>): { exec: Exec; calls: Call[]; cwds: string[] } {
	const calls: Call[] = [];
	const cwds: string[] = [];
	const exec: Exec = (cmd, args, opts) => {
		calls.push([cmd, args, opts.input]);
		cwds.push(opts.cwd);
		return { status: 0, stdout: '', stderr: '', ...result };
	};
	return { exec, calls, cwds };
}

test('botUserId: gh api /users/<slug>[bot] --jq .id, the number from stdout', async () => {
	const { exec, calls } = fake({ stdout: '42\n' });
	expect(await ghGitHub(REPO, exec).botUserId('acme-bot')).toBe(42);
	expect(calls).toEqual([['gh', ['api', '/users/acme-bot[bot]', '--jq', '.id'], undefined]]);
});

test('botUserId: an empty or non-numeric reply throws', async () => {
	for (const stdout of ['', 'null\n']) {
		const { exec } = fake({ stdout });
		await expect(ghGitHub(REPO, exec).botUserId('acme-bot')).rejects.toThrow(
			'gh api returned no user id for acme-bot[bot]',
		);
	}
});

test('createPr: the body over stdin, --base only when set, the URL is the last stdout line', async () => {
	const stdout = 'Creating pull request…\nhttps://github.com/acme/app/pull/8\n';
	const pr = { head: 'stack/v1.2.3', title: 'chore(stack): canon 1.2.3', body: 'PR body\n' };
	const head = [
		'pr',
		'create',
		'--title',
		'chore(stack): canon 1.2.3',
		'--body-file',
		'-',
		'--head',
		'stack/v1.2.3',
	];

	const plain = fake({ stdout });
	expect(await ghGitHub(REPO, plain.exec).createPr(pr)).toBe('https://github.com/acme/app/pull/8');
	expect(plain.calls).toEqual([['gh', head, 'PR body\n']]);

	const empty = fake({ stdout });
	await ghGitHub(REPO, empty.exec).createPr({ ...pr, base: '' });
	expect(empty.calls[0]?.[1]).toEqual(head);

	const staged = fake({ stdout });
	await ghGitHub(REPO, staged.exec).createPr({ ...pr, base: 'staging' });
	expect(staged.calls[0]?.[1]).toEqual([...head, '--base', 'staging']);
});

test('a non-zero gh code throws with stderr', async () => {
	const { exec } = fake({ status: 1, stderr: 'HTTP 403\n' });
	await expect(
		ghGitHub(REPO, exec).createPr({ head: 'stack/v1.2.3', title: 't', body: 'b' }),
	).rejects.toThrow('gh pr create exited with 1: HTTP 403');
});

test('every gh call runs in the repository cwd', async () => {
	const f = fake({ stdout: '42\n' });
	const github = ghGitHub(REPO, f.exec);
	await github.botUserId('acme-bot');
	const prs = fake({ stdout: '[]' });
	const listAndClose = ghGitHub(REPO, prs.exec);
	await listAndClose.openPrs();
	await listAndClose.closePr(7, 'c');
	const branch = fake({ stdout: 'main\n' });
	await ghGitHub(REPO, branch.exec).defaultBranch();
	const g = fake({ stdout: 'https://github.com/acme/app/pull/8\n' });
	await ghGitHub(REPO, g.exec).createPr({ head: 'h', title: 't', body: 'b' });
	expect(f.cwds).toEqual([REPO]);
	expect(g.cwds).toEqual([REPO]);
	expect(prs.cwds).toEqual([REPO, REPO]);
	expect(branch.cwds).toEqual([REPO]);
});

test('status null without a signal throws with exited with null', async () => {
	const { exec } = fake({ status: null, stderr: 'boom\n' });
	await expect(ghGitHub(REPO, exec).openPrs()).rejects.toThrow('gh pr list exited with null: boom');
});

test('gh killed by a signal: the throw names the signal', async () => {
	const { exec } = fake({ status: null, signal: 'SIGTERM' });
	await expect(ghGitHub(REPO, exec).openPrs()).rejects.toThrow('gh pr list killed by SIGTERM');
});

test('createPr: gh exiting 0 with empty stdout throws instead of an empty URL', async () => {
	const { exec } = fake({ status: 0, stdout: '' });
	await expect(ghGitHub(REPO, exec).createPr({ head: 'h', title: 't', body: 'b' })).rejects.toThrow(
		'no PR URL',
	);
});

test('spawnExec: no such binary gives status null and an error naming the binary', () => {
	const r = spawnExec('stack-no-such-binary', [], { cwd: tmpdir() });
	expect(r.status).toBeNull();
	expect(r.stdout).toBe('');
	expect(r.stderr).toContain('stack-no-such-binary');
});

test('spawnExec: input goes to stdin, stdout is a string, cwd applies', () => {
	expect(spawnExec('cat', [], { cwd: tmpdir(), input: 'x' })).toMatchObject({
		status: 0,
		stdout: 'x',
	});
	expect(spawnExec('pwd', [], { cwd: realpathSync(tmpdir()) }).stdout.trim()).toBe(
		realpathSync(tmpdir()),
	);
});

test('spawnExec: a process killed by a signal has signal in the result', () => {
	const r = spawnExec('sh', ['-c', 'kill -TERM $$'], { cwd: tmpdir() });
	expect(r.status).toBeNull();
	expect(r.signal).toBe('SIGTERM');
});

test('defaultBranch: gh repo view --json defaultBranchRef --jq .defaultBranchRef.name, the name without a newline', async () => {
	const { exec, calls } = fake({ stdout: 'main\n' });
	expect(await ghGitHub(REPO, exec).defaultBranch()).toBe('main');
	expect(calls).toStrictEqual([
		[
			'gh',
			['repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'],
			undefined,
		],
	]);
});

test('defaultBranch: an empty reply throws', async () => {
	const { exec } = fake({ stdout: '\n' });
	await expect(ghGitHub(REPO, exec).defaultBranch()).rejects.toThrow(
		'gh repo view returned no default branch',
	);
});

const PR_JSON = (author: unknown, n = 7): Record<string, unknown> => ({
	number: n,
	url: `https://github.com/acme/app/pull/${n}`,
	headRefName: 'stack/v1.12.0',
	baseRefName: 'main',
	author,
});

test('openPrs: gh pr list of open ones, limit 1000, fields; app/<slug> → <slug>[bot]', async () => {
	const stdout = JSON.stringify([
		PR_JSON({ login: 'app/acme-bot', is_bot: true }),
		PR_JSON({ login: 'alice', is_bot: false }, 8),
		PR_JSON({ login: 'apple', is_bot: false }, 9),
	]);
	const { exec, calls } = fake({ stdout });
	expect(await ghGitHub(REPO, exec).openPrs()).toStrictEqual([
		{
			number: 7,
			url: 'https://github.com/acme/app/pull/7',
			head: 'stack/v1.12.0',
			base: 'main',
			author: 'acme-bot[bot]',
		},
		{
			number: 8,
			url: 'https://github.com/acme/app/pull/8',
			head: 'stack/v1.12.0',
			base: 'main',
			author: 'alice',
		},
		{
			number: 9,
			url: 'https://github.com/acme/app/pull/9',
			head: 'stack/v1.12.0',
			base: 'main',
			author: 'apple',
		},
	]);
	expect(calls).toStrictEqual([
		[
			'gh',
			[
				'pr',
				'list',
				'--state',
				'open',
				'--limit',
				'1000',
				'--json',
				'number,url,headRefName,baseRefName,author',
			],
			undefined,
		],
	]);
});

test('openPrs: a null author gives an empty login', async () => {
	const { exec } = fake({ stdout: JSON.stringify([PR_JSON(null)]) });
	expect((await ghGitHub(REPO, exec).openPrs()).map((p) => p.author)).toStrictEqual(['']);
});

test('openPrs: an empty list is []', async () => {
	const { exec } = fake({ stdout: '[]\n' });
	expect(await ghGitHub(REPO, exec).openPrs()).toStrictEqual([]);
});

test('openPrs: a reply that is not an array throws with the reply text', async () => {
	for (const stdout of ['{}', 'null']) {
		const { exec } = fake({ stdout });
		await expect(ghGitHub(REPO, exec).openPrs()).rejects.toThrow(
			`gh pr list returned no list: ${JSON.stringify(stdout)}`,
		);
	}
});

test('closePr: gh pr close <number> --comment <text>, without --delete-branch', async () => {
	const { exec, calls } = fake({});
	const text = 'Superseded by https://github.com/acme/app/pull/9 — canon 1.13.0.';
	expect(await ghGitHub(REPO, exec).closePr(7, text)).toBeUndefined();
	expect(calls).toStrictEqual([['gh', ['pr', 'close', '7', '--comment', text], undefined]]);
});

test('closePr: a non-zero code throws with stderr', async () => {
	const { exec } = fake({ status: 1, stderr: 'HTTP 403\n' });
	await expect(ghGitHub(REPO, exec).closePr(7, 'c')).rejects.toThrow(
		'gh pr close exited with 1: HTTP 403',
	);
});
