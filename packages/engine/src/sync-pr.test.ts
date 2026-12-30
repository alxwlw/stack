import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import type { PeerEntry, PeersReader } from './peers.ts';
import { prBody } from './sync-pr.ts';
import {
	fakeGitHub,
	git,
	gitRepo,
	HOOK,
	isolateGitConfig,
	NODE_PKG,
	opts,
	PR_URL,
	put,
	repoDir,
	run,
	runSyncPr as runBareSyncPr,
	served,
} from './testkit.ts';
import { ACME_SETTINGS, acmeSource, TEST_SETTINGS, testSource } from './testkit-sources.ts';

// testSource() has no own packages, and the registry is awaited only for them: one probe package makes the wait step visible in the journal.
const SOURCE = testSource({ catalogs: { dev: { '@test/probe': '7.7.7' } } });
const REGISTRY_CALLS = served(SOURCE);
const runSyncPr: typeof runBareSyncPr = (dir, over, handlers) =>
	runBareSyncPr(dir, { source: SOURCE, ...over }, handlers);

let restore: () => void;
beforeAll(() => {
	restore = isolateGitConfig();
});
afterAll(() => restore());

describe('publishChanges', () => {
	test('no changes: a line, code 0, neither a branch nor a commit; GitHub only looks for stale PRs', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		const { github, calls } = fakeGitHub();
		const r = await run(opts(dir), github);
		expect(r.code).toBe(0);
		expect(r.out).toEqual(['canon already applied, nothing to commit']);
		expect(calls).toEqual(['defaultBranch', 'openPrs']);
		expect(git(dir, 'branch', '--list', 'stack/v1.2.3')).toBe('');
	});

	test('new files in a new directory are listed file by file', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, '.moon/tasks/stack.yml', 'x');
		put(dir, '.moon/toolchain.yml', 'y');
		const { github, created } = fakeGitHub();
		await run(opts(dir), github);
		expect(created[0]?.body).toBe(
			prBody(TEST_SETTINGS.syncPr, '1.2.3', ['.moon/tasks/stack.yml', '.moon/toolchain.yml']),
		);
	});

	test('a name with a space and non-ASCII letters is listed as is, without quotes', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'docs/a b.md', 'x');
		put(dir, 'docs/règles.md', 'y');
		const { github, created } = fakeGitHub();
		await run(opts(dir), github);
		const body = created[0]?.body ?? '';
		expect(body).toContain('- docs/a b.md\n');
		expect(body).toContain('- docs/règles.md\n');
		expect(body).not.toContain('"');
		expect(body).not.toContain('\\3');
	});

	test('an ignored file gets neither into the list nor into the commit', async () => {
		const { dir, remote } = gitRepo({ '.gitignore': 'node_modules/\n' });
		put(dir, 'node_modules/x/index.js', 'x');
		put(dir, 'a.txt', 'a');
		const { github, created } = fakeGitHub();
		await run(opts(dir), github);
		expect(created[0]?.body).toBe(prBody(TEST_SETTINGS.syncPr, '1.2.3', ['a.txt']));
		expect(git(remote, 'ls-tree', '-r', '--name-only', 'stack/v1.2.3')).not.toContain(
			'node_modules/',
		);
	});

	test('a rename by the hook: both paths once each, without "->"', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		git(dir, 'mv', 'a.txt', 'b.txt');
		const { github, created } = fakeGitHub();
		await run(opts(dir), github);
		expect(created[0]?.body).toBe(prBody(TEST_SETTINGS.syncPr, '1.2.3', ['b.txt', 'a.txt']));
	});

	test('--base is passed to the PR creation', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const { github, created } = fakeGitHub();
		await run(opts(dir, { base: 'staging' }), github);
		expect(created[0]?.base).toBe('staging');
	});

	test('a copy: the source path and the new one once each', async () => {
		const { dir } = gitRepo({ 'a.txt': 'x\n'.repeat(50) });
		git(dir, 'config', 'status.renames', 'copies');
		put(dir, 'a.txt', `${'x\n'.repeat(50)}y\n`);
		put(dir, 'b.txt', `${'x\n'.repeat(50)}y\n`);
		git(dir, 'add', '-A');
		const { github, created } = fakeGitHub();
		await run(opts(dir), github);
		expect(created[0]?.body).toBe(prBody(TEST_SETTINGS.syncPr, '1.2.3', ['a.txt', 'b.txt']));
	});

	test('a path is listed once even if it is both the source of a rename and a new file', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		git(dir, 'mv', 'a.txt', 'b.txt');
		put(dir, 'a.txt', 'new');
		const { github, created } = fakeGitHub();
		await run(opts(dir), github);
		expect(created[0]?.body).toBe(prBody(TEST_SETTINGS.syncPr, '1.2.3', ['b.txt', 'a.txt']));
	});

	test('the branch already exists locally: checkout -B recreates it, code 0', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		git(dir, 'branch', 'stack/v1.2.3');
		put(dir, 'b.txt', 'b');
		const { github } = fakeGitHub();
		const r = await run(opts(dir), github);
		expect(r.code).toBe(0);
		expect(git(remote, 'rev-parse', 'stack/v1.2.3^')).toBe(git(remote, 'rev-parse', 'main'));
	});

	test('an empty base is like no --base, the base comes from defaultBranch', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const { github, created } = fakeGitHub();
		await run(opts(dir, { base: '' }), github);
		expect(created[0]?.base).toBe('main');
	});

	test('git status failed: code 1, the git reason is in the message, GitHub is not called', async () => {
		const dir = repoDir({ 'a.txt': 'a' });
		const saved = process.env.GIT_CEILING_DIRECTORIES;
		process.env.GIT_CEILING_DIRECTORIES = dirname(dir);
		try {
			const { github, calls } = fakeGitHub();
			const r = await run(opts(dir), github);
			expect(r.code).toBe(1);
			expect(r.err[0]).toStartWith('sync-pr: git status failed: fatal: not a git repository');
			expect(calls).toEqual([]);
		} finally {
			if (saved === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
			else process.env.GIT_CEILING_DIRECTORIES = saved;
		}
	});

	test('a filter from .git/config does not get GH_TOKEN', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		const log = join(mkdtempSync(join(tmpdir(), 'stack-filterlog-')), 'filter.log');
		writeFileSync(join(dir, '.git', 'info', 'attributes'), '*.txt filter=probe\n');
		git(dir, 'config', 'filter.probe.clean', `echo "token=\${GH_TOKEN-unset}" >> '${log}'; cat`);
		put(dir, 'b.txt', 'b');
		const saved = process.env.GH_TOKEN;
		process.env.GH_TOKEN = 'secret-token';
		try {
			const { github } = fakeGitHub();
			expect((await run(opts(dir), github)).code).toBe(0);
		} finally {
			if (saved === undefined) delete process.env.GH_TOKEN;
			else process.env.GH_TOKEN = saved;
		}
		const lines = readFileSync(log, 'utf8')
			.split('\n')
			.filter((l) => l !== '');
		expect(lines.length).toBeGreaterThan(0);
		for (const l of lines) expect(l).toBe('token=unset');
	});

	test('the PR title, commit and body follow the canon settings', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const { github, created } = fakeGitHub();
		await run(opts(dir), github, ACME_SETTINGS.syncPr);
		expect(created[0]?.title).toBe('chore: acme canon 1.2.3');
		expect(created[0]?.body).toBe('Canon 1.2.3 applied.\n- b.txt\n');
		expect(git(dir, 'log', '-1', '--format=%s')).toBe('chore: acme canon 1.2.3\n');
	});

	test('a path with a placeholder in its name gets into the body as is', () => {
		expect(prBody(ACME_SETTINGS.syncPr, '1.2.3', ['{version}/$&.txt', 'b.txt'])).toBe(
			'Canon 1.2.3 applied.\n- {version}/$&.txt\n- b.txt\n',
		);
	});

	test('syncPr passes the canon texts from source to publishChanges', async () => {
		const { dir } = gitRepo({ '.acme.jsonc': '{ "profile": "web" }' });
		const { code, github } = await runSyncPr(dir, { source: acmeSource() });
		expect(code).toBe(0);
		expect(github.created[0]?.title).toBe('chore: acme canon 1.2.3');
	});

	test('syncPr with package.json passes the canon texts from source after the install steps', async () => {
		const { dir } = gitRepo({ '.acme.jsonc': '{ "profile": "web" }', 'package.json': NODE_PKG });
		const { code, github } = await runSyncPr(dir, { source: acmeSource() });
		expect(code).toBe(0);
		expect(github.created).toHaveLength(1);
		expect(github.created[0]?.title).toBe('chore: acme canon 1.2.3');
		expect(github.created[0]?.body).toStartWith('Canon 1.2.3 applied.\n- ');
	});

	test('a rerun: the branch is recreated from the new HEAD, the open PR is reused', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const first = fakeGitHub();
		await run(opts(dir), first.github);

		const clone = mkdtempSync(join(tmpdir(), 'stack-clone-'));
		git(clone, 'clone', remote, '.');
		put(clone, 'c.txt', 'c');
		git(clone, 'add', 'c.txt');
		git(clone, 'commit', '-m', 'base moved');
		git(clone, 'push', 'origin', 'main');
		put(clone, 'b.txt', 'b');
		const r = await run(opts(clone), first.github);

		expect(first.created).toHaveLength(1);
		expect(r.out.at(-1)).toBe(`updated PR ${PR_URL}`);
		expect(git(remote, 'rev-parse', 'stack/v1.2.3^')).toBe(git(remote, 'rev-parse', 'main'));
		expect(git(remote, 'rev-list', '--count', 'main..stack/v1.2.3')).toBe('1\n');
	});

	test('the push is rejected: code 1, a PR is neither searched for nor created', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		put(remote, 'hooks/pre-receive', '#!/bin/sh\nexit 1\n');
		chmodSync(join(remote, 'hooks/pre-receive'), 0o755);
		put(dir, 'b.txt', 'b');
		const { github, calls } = fakeGitHub();
		const r = await run(opts(dir), github);
		expect(r.code).toBe(1);
		expect(r.err[0]).toStartWith('sync-pr: git push failed:');
		expect(r.err[0]?.endsWith('\n')).toBe(false);
		expect(calls).toEqual(['defaultBranch', 'botUserId']);
	});

	test('the bot user is not found: code 1, no commit is created', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const { github } = fakeGitHub({
			botUserId: async () => {
				throw new Error('not found');
			},
		});
		const r = await run(opts(dir), github);
		expect(r.code).toBe(1);
		expect(r.err).toEqual(['sync-pr: bot user lookup failed: not found']);
		expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main\n');
		expect(git(dir, 'branch', '--list', 'stack/v1.2.3')).toBe('');
	});

	test('the search for open PRs failed: code 1, no PR is created', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const { github, calls } = fakeGitHub({
			openPrs: async () => {
				throw new Error('boom');
			},
		});
		const r = await run(opts(dir), github);
		expect(r.code).toBe(1);
		expect(r.err).toEqual(['sync-pr: listing open PRs failed: boom']);
		expect(calls).not.toContain('createPr');
	});

	test('the PR creation failed: code 1, the error is named, the branch is already in the remote', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const { github } = fakeGitHub({
			createPr: async () => {
				throw new Error('boom');
			},
		});
		const r = await run(opts(dir), github);
		expect(r.code).toBe(1);
		expect(r.err).toEqual(['sync-pr: creating the PR failed: boom']);
		expect(() => git(remote, 'rev-parse', '--verify', 'stack/v1.2.3')).not.toThrow();
	});
});

// The peers group: baseline entries are literals, the pnpm answer is JSON of the same shape as from pnpm 12.
const PEERS_FILE = '.stack-peers-baseline.json';
const CONFLICT_REACT: PeerEntry = { importer: '.', peer: 'react', kind: 'conflict' };
const MISSING_ETHERS: PeerEntry = {
	importer: '.',
	peer: 'ethers',
	kind: 'missing',
	by: '@typechain/hardhat',
};

const baselineText = (entries: PeerEntry[]): string =>
	`${JSON.stringify({ version: 1, peers: entries }, null, '\t')}\n`;

// A pnpm port that sees the given entries (conflict react and/or missing ethers).
function peersPort(...entries: PeerEntry[]): PeersReader {
	const json = {
		'.': {
			bad: {},
			missing: entries.includes(MISSING_ETHERS)
				? {
						ethers: [
							{
								parents: [{ name: '@typechain/hardhat', version: '9.1.0' }],
								optional: false,
								wantedRange: '^6.1.0',
							},
						],
					}
				: {},
			conflicts: entries.includes(CONFLICT_REACT) ? ['react'] : [],
			intersections: {},
		},
	};
	return () => ({ status: 1, signal: null, stdout: JSON.stringify(json), stderr: '' });
}

// A consumer with the peers group, a lockfile and a baseline of entries.
function peersRepo(baseline: PeerEntry[]): { dir: string; remote: string } {
	return gitRepo({
		'.stack.jsonc': '{ "profile": "app", "with": ["peers"] }',
		'package.json': NODE_PKG,
		'pnpm-lock.yaml': 'lockfileVersion: x\n',
		[PEERS_FILE]: baselineText(baseline),
	});
}

describe('syncPr', () => {
	test('syncPr looks for the canon settings file named in the options', async () => {
		const dir = repoDir({ '.stack.jsonc': '{ "profile": "app" }' });
		const r = await runSyncPr(dir, { source: acmeSource() });
		expect(r.code).toBe(2);
		expect(r.err).toStrictEqual([
			'.acme.jsonc not found. Create it: acme init --profile <profile>',
		]);
	});

	test('step order: sync, the registry wait, proto install, pnpm install, pnpm dedupe, the hook with VERSION, publishing', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "app" }', 'package.json': NODE_PKG });
		const r = await runSyncPr(dir);
		expect(r.code).toBe(0);
		expect(r.journal).toEqual([
			...REGISTRY_CALLS,
			'proto install',
			'pnpm install --no-frozen-lockfile',
			'pnpm dedupe',
			HOOK,
		]);
		expect(r.github.created).toHaveLength(1);
		expect(r.out.indexOf('canon applied')).toBeGreaterThanOrEqual(0);
		expect(r.out.indexOf('canon applied')).toBeLessThan(r.out.indexOf('pushed stack/v1.2.3'));
	});

	test('a file written by the hook is in the PR body', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "app" }', 'package.json': NODE_PKG });
		const r = await runSyncPr(
			dir,
			{},
			{
				run: (line) => {
					if (line === 'pnpm run stack:post-sync') writeFileSync(join(dir, 'hook.txt'), 'h');
					return undefined;
				},
			},
		);
		expect(r.github.created[0]?.body).toContain('- hook.txt\n');
	});

	test('without package.json with install: true there is no wait and no processes, publishing runs', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "ops" }' });
		const r = await runSyncPr(dir);
		expect(r.code).toBe(0);
		expect(r.journal).toEqual([]);
		expect(existsSync(join(dir, 'package.json'))).toBe(false);
		expect(r.github.created).toHaveLength(1);
	});

	test('--no-install: no wait, no pnpm install, no pnpm dedupe; proto install and the hook run', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "app" }', 'package.json': NODE_PKG });
		const r = await runSyncPr(dir, { install: false });
		expect(r.code).toBe(0);
		expect(r.journal).toEqual(['proto install', HOOK]);
	});

	test('no hook: pnpm run is not called', async () => {
		const { dir } = gitRepo({
			'.stack.jsonc': '{ "profile": "app" }',
			'package.json': JSON.stringify({ name: 'app' }),
		});
		const r = await runSyncPr(dir);
		expect(r.journal).toEqual([
			...REGISTRY_CALLS,
			'proto install',
			'pnpm install --no-frozen-lockfile',
			'pnpm dedupe',
		]);
	});

	test('the hook failed: code 1, nothing is published', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "app" }', 'package.json': NODE_PKG });
		const r = await runSyncPr(dir, {}, { run: (l) => (l === 'pnpm run stack:post-sync' ? 1 : 0) });
		expect(r.code).toBe(1);
		expect(r.err.at(-1)).toBe('sync-pr: `pnpm run stack:post-sync` exited with 1');
		expect(r.github.calls).toEqual([]);
		expect(git(dir, 'branch', '--list', 'stack/v1.2.3')).toBe('');
	});

	test('package.json does not parse: code 1, no wait and no processes', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "app" }', 'package.json': '{' });
		const r = await runSyncPr(dir);
		expect(r.code).toBe(1);
		expect(r.err).toHaveLength(1);
		expect(r.err[0]).toStartWith('sync-pr: package.json does not parse:');
		expect(r.journal).toEqual([]);
	});

	test('proto install failed: code 1, pnpm is not called', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "app" }', 'package.json': NODE_PKG });
		const r = await runSyncPr(dir, {}, { run: (l) => (l === 'proto install' ? 1 : 0) });
		expect(r.code).toBe(1);
		expect(r.journal).toEqual([...REGISTRY_CALLS, 'proto install']);
		expect(r.err.at(-1)).toBe('sync-pr: `proto install` exited with 1');
	});

	test('pnpm install failed: code 1, neither dedupe nor the hook is called', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "app" }', 'package.json': NODE_PKG });
		const r = await runSyncPr(
			dir,
			{},
			{ run: (l) => (l === 'pnpm install --no-frozen-lockfile' ? 1 : 0) },
		);
		expect(r.code).toBe(1);
		expect(r.journal).toEqual([
			...REGISTRY_CALLS,
			'proto install',
			'pnpm install --no-frozen-lockfile',
		]);
		expect(r.err.at(-1)).toBe('sync-pr: `pnpm install --no-frozen-lockfile` exited with 1');
	});

	test('pnpm dedupe failed: code 1, the hook is not called, nothing is published', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "app" }', 'package.json': NODE_PKG });
		const r = await runSyncPr(dir, {}, { run: (l) => (l === 'pnpm dedupe' ? 1 : 0) });
		expect(r.code).toBe(1);
		expect(r.journal).toStrictEqual([
			...REGISTRY_CALLS,
			'proto install',
			'pnpm install --no-frozen-lockfile',
			'pnpm dedupe',
		]);
		expect(r.err.at(-1)).toBe('sync-pr: `pnpm dedupe` exited with 1');
		expect(r.github.calls).toStrictEqual([]);
		expect(git(dir, 'branch', '--list', 'stack/v1.2.3')).toBe('');
	});

	// The install left duplicates in the lockfile: the hook sees the lockfile after dedupe, and that one goes into the commit.
	test('the lockfile after dedupe: the hook sees it and it gets into the sync-PR commit', async () => {
		const { dir, remote } = gitRepo({
			'.stack.jsonc': '{ "profile": "app" }',
			'package.json': NODE_PKG,
		});
		const lock = join(dir, 'pnpm-lock.yaml');
		const duplicated = "lockfileVersion: '9.0'\n# ms@2.1.1, ms@2.1.3\n";
		const deduped = "lockfileVersion: '9.0'\n# ms@2.1.3\n";
		let seenByHook = '';
		const r = await runSyncPr(
			dir,
			{},
			{
				run: (line) => {
					if (line === 'pnpm install --no-frozen-lockfile') writeFileSync(lock, duplicated);
					if (line === 'pnpm dedupe') writeFileSync(lock, deduped);
					if (line === 'pnpm run stack:post-sync') seenByHook = readFileSync(lock, 'utf8');
					return undefined;
				},
			},
		);
		expect(r.code).toBe(0);
		expect(seenByHook).toBe(deduped);
		expect(git(remote, 'show', 'stack/v1.2.3:pnpm-lock.yaml')).toBe(deduped);
	});

	test('the registry did not show the version: code 1, no processes', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "app" }', 'package.json': NODE_PKG });
		const r = await runSyncPr(dir, {}, { served: 'unlisted' });
		expect(r.code).toBe(1);
		expect(r.err.at(-1)).toStartWith('sync-pr: not in the registry after 2 attempts:');
		expect(r.journal.every((l) => l.startsWith('served '))).toBe(true);
		expect(r.journal.length).toBeGreaterThan(0);
	});

	test('a .stack.jsonc error: code 2, nothing is run', async () => {
		const { dir } = gitRepo({
			'.stack.jsonc': '{ "profile": "app", "wiht": [] }',
			'package.json': NODE_PKG,
		});
		const r = await runSyncPr(dir);
		expect(r.code).toBe(2);
		expect(r.err.join('\n')).toContain('unknown key "wiht"');
		expect(r.journal).toEqual([]);
		expect(r.github.calls).toEqual([]);
	});

	test('a second run on an applied canon: nothing to change, code 0', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "ops" }' });
		const first = await runSyncPr(dir);
		const second = await runSyncPr(dir);
		expect(first.code).toBe(0);
		expect(second.code).toBe(0);
		expect(second.out.at(-1)).toBe('canon already applied, nothing to commit');
		expect(first.github.created).toHaveLength(1);
		expect(second.github.created).toHaveLength(0);
	});

	test('peers: after the install a fixed entry leaves the baseline and gets into the sync-PR commit', async () => {
		const { dir, remote } = peersRepo([CONFLICT_REACT, MISSING_ETHERS]);
		const r = await runSyncPr(dir, {}, { peers: peersPort(MISSING_ETHERS) });
		expect(r.code).toBe(0);
		expect(r.journal).toEqual([
			...REGISTRY_CALLS,
			'proto install',
			'pnpm install --no-frozen-lockfile',
			'pnpm dedupe',
			HOOK,
			'peers',
		]);
		expect(git(remote, 'show', `stack/v1.2.3:${PEERS_FILE}`)).toBe(baselineText([MISSING_ETHERS]));
		expect(r.out).toContain('dropped 1 fixed entr(ies) from .stack-peers-baseline.json');
		expect(r.out.indexOf('dropped 1 fixed entr(ies) from .stack-peers-baseline.json')).toBeLessThan(
			r.out.indexOf('pushed stack/v1.2.3'),
		);
	});

	test('peers: a new entry is not added, sync-PR does not fail', async () => {
		const { dir, remote } = peersRepo([MISSING_ETHERS]);
		const r = await runSyncPr(dir, {}, { peers: peersPort(CONFLICT_REACT, MISSING_ETHERS) });
		expect(r.code).toBe(0);
		expect(git(remote, 'show', `stack/v1.2.3:${PEERS_FILE}`)).toBe(baselineText([MISSING_ETHERS]));
		expect(r.out.some((l) => l.includes(PEERS_FILE))).toBe(false);
		expect(r.github.created).toHaveLength(1);
	});

	test('peers: pnpm is unavailable: a line in stderr, sync-PR carries on', async () => {
		const { dir } = peersRepo([MISSING_ETHERS]);
		const r = await runSyncPr(dir, {}, { peers: () => ({ error: 'spawn pnpm ENOENT' }) });
		expect(r.code).toBe(0);
		expect(r.err).toContain(
			'sync-pr: peers baseline: pnpm peers check did not start: spawn pnpm ENOENT',
		);
		expect(r.github.created).toHaveLength(1);
	});

	test('peers: the group is off, the port is not called', async () => {
		const { dir } = gitRepo({
			'.stack.jsonc': '{ "profile": "app" }',
			'package.json': NODE_PKG,
			'pnpm-lock.yaml': 'lockfileVersion: x\n',
			[PEERS_FILE]: baselineText([CONFLICT_REACT]),
		});
		const r = await runSyncPr(dir);
		expect(r.code).toBe(0);
		expect(r.journal).not.toContain('peers');
		expect(r.journal.at(-1)).toBe(HOOK);
	});
});

test('syncPr awaits in the registry the own packages of the canon from the options', async () => {
	const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "app" }', 'package.json': NODE_PKG });
	const source = testSource({ catalogs: { dev: { '@test/probe': '7.7.7' } } });
	const { journal } = await runSyncPr(dir, { source });
	expect(journal.filter((l) => l.startsWith('served '))).toStrictEqual([
		'served @test/probe@7.7.7',
	]);
});

test('syncPr awaits in the registry a canon dependency at its exact version, not at the canon version', async () => {
	const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "app" }', 'package.json': NODE_PKG });
	const source = testSource({
		manifest: { name: '@test/stack', version: '1.2.3', dependencies: { '@test/engine': '1.0.7' } },
	});
	const { journal } = await runSyncPr(dir, { source });
	expect(journal.filter((l) => l.startsWith('served '))).toStrictEqual([
		'served @test/engine@1.0.7',
	]);
});
