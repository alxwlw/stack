import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { inProcessRepoRules } from './repo-rules-port.ts';
import {
	git,
	gitRepo,
	HOOK,
	isolateGitConfig,
	NODE_PKG,
	runSyncPr as runBareSyncPr,
	served,
} from './testkit.ts';
import { testSource } from './testkit-sources.ts';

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

const FILE = '.repo-rules-baseline.json';
const DISABLE = '// eslint-disable-next-line no-console\nconsole.log(1);\n';
const WITH_GROUP = '{ "profile": "app", "with": ["repo-rules"] }';
const baseline = (entries: Record<string, number>): string =>
	`${JSON.stringify({ version: 1, rules: { 'suppression-reason': entries } }, null, 2)}\n`;
const lowered = (n: number): string => `repo-rules baseline: lowered ${n} entr(ies) in ${FILE}`;
const call = (dir: string): string => `repo-rules -C ${dir} baseline --drop-fixed`;
const onBranch = (remote: string): string => git(remote, 'show', `stack/v1.2.3:${FILE}`);

// One entry is fixed, one has grown, one violation is new.
const mixedRepo = (
	config = WITH_GROUP,
	manifest: Record<string, string> = { 'package.json': NODE_PKG },
): { dir: string; remote: string } =>
	gitRepo({
		'.stack.jsonc': config,
		...manifest,
		'src/fixed.ts': 'console.log(1);\n',
		'src/grown.ts': `${DISABLE}${DISABLE}`,
		'src/new.ts': DISABLE,
		[FILE]: baseline({ 'src/fixed.ts': 1, 'src/grown.ts': 1 }),
	});

describe('syncPr: baseline repo-rules', () => {
	test('a fixed entry leaves the baseline and gets into the commit; growth and new ones are not recorded', async () => {
		const { dir, remote } = mixedRepo();
		const r = await runSyncPr(dir, {}, { repoRules: inProcessRepoRules });
		expect(r.code).toBe(0);
		expect(r.journal).toStrictEqual([
			...REGISTRY_CALLS,
			'proto install',
			'pnpm install --no-frozen-lockfile',
			'pnpm dedupe',
			HOOK,
			call(dir),
		]);
		expect(onBranch(remote)).toBe(baseline({ 'src/grown.ts': 1 }));
		expect(r.out).toContain(lowered(1));
		expect(r.out.indexOf(lowered(1))).toBeLessThan(r.out.indexOf('pushed stack/v1.2.3'));
		expect(r.err.some((l) => l.includes('repo-rules'))).toBe(false);
	});

	test('nothing to fix: the baseline file in the commit is the old one byte for byte', async () => {
		const hand =
			'{\n    "version": 1,\n    "rules": {\n        "suppression-reason": {\n' +
			'            "src/z.ts": 1,\n            "src/a.ts": 1\n        }\n    }\n}\n';
		const { dir, remote } = gitRepo({
			'.stack.jsonc': WITH_GROUP,
			'package.json': NODE_PKG,
			'src/z.ts': DISABLE,
			'src/a.ts': `${DISABLE}${DISABLE}`,
			[FILE]: hand,
		});
		const r = await runSyncPr(dir, {}, { repoRules: inProcessRepoRules });
		expect(r.code).toBe(0);
		expect(r.journal).toContain(call(dir));
		expect(onBranch(remote)).toBe(hand);
		expect(git(remote, 'diff', '--name-only', 'main', 'stack/v1.2.3')).not.toContain(FILE);
		expect(r.out.some((l) => l.includes('repo-rules baseline'))).toBe(false);
	});

	test('no baseline file: the mode does not create one', async () => {
		const { dir, remote } = gitRepo({
			'.stack.jsonc': WITH_GROUP,
			'package.json': NODE_PKG,
			'src/a.ts': DISABLE,
		});
		const r = await runSyncPr(dir, {}, { repoRules: inProcessRepoRules });
		expect(r.code).toBe(0);
		expect(r.journal).toContain(call(dir));
		expect(existsSync(join(dir, FILE))).toBe(false);
		expect(git(remote, 'ls-tree', '-r', '--name-only', 'stack/v1.2.3')).not.toContain(FILE);
		expect(r.github.created).toHaveLength(1);
	});

	test('a baseline that does not parse: a line in stderr, the file is untouched, sync-PR carries on', async () => {
		const { dir, remote } = gitRepo({
			'.stack.jsonc': WITH_GROUP,
			'package.json': NODE_PKG,
			'src/a.ts': DISABLE,
			[FILE]: '{ not json',
		});
		const r = await runSyncPr(dir, {}, { repoRules: inProcessRepoRules });
		expect(r.code).toBe(0);
		const lines = r.err.filter((l) => l.startsWith('sync-pr: repo-rules baseline: '));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toStartWith(`sync-pr: repo-rules baseline: ${FILE}: not JSON (`);
		expect(onBranch(remote)).toBe('{ not json');
		expect(r.github.created).toHaveLength(1);
	});

	test('the group is off: the port is not called, the baseline file is unchanged', async () => {
		const { dir, remote } = mixedRepo('{ "profile": "app" }');
		const r = await runSyncPr(
			dir,
			{},
			{
				repoRules: () => {
					throw new Error('repo-rules called');
				},
			},
		);
		expect(r.code).toBe(0);
		expect(r.journal.some((l) => l.startsWith('repo-rules'))).toBe(false);
		expect(r.journal.at(-1)).toBe(HOOK);
		expect(onBranch(remote)).toBe(baseline({ 'src/fixed.ts': 1, 'src/grown.ts': 1 }));
	});

	test('a repository without package.json: the mode runs, the entry goes into the commit', async () => {
		const { dir, remote } = mixedRepo('{ "profile": "ops", "with": ["repo-rules"] }', {});
		const r = await runSyncPr(dir, {}, { repoRules: inProcessRepoRules });
		expect(r.code).toBe(0);
		expect(r.journal).toStrictEqual([call(dir)]);
		expect(onBranch(remote)).toBe(baseline({ 'src/grown.ts': 1 }));
	});

	test('--no-install: the mode runs', async () => {
		const { dir, remote } = mixedRepo();
		const r = await runSyncPr(dir, { install: false }, { repoRules: inProcessRepoRules });
		expect(r.code).toBe(0);
		expect(r.journal).toStrictEqual(['proto install', HOOK, call(dir)]);
		expect(onBranch(remote)).toBe(baseline({ 'src/grown.ts': 1 }));
	});

	test('a mode failure without text: the reason comes from the code; the port gets an empty environment', async () => {
		const seen: { argv: string[]; env: NodeJS.ProcessEnv }[] = [];
		const { dir } = mixedRepo();
		const r = await runSyncPr(
			dir,
			{},
			{
				repoRules: (argv, env) => {
					seen.push({ argv, env });
					return { code: 2, out: 'ignored', err: '' };
				},
			},
		);
		expect(r.code).toBe(0);
		expect(seen).toStrictEqual([{ argv: ['-C', dir, 'baseline', '--drop-fixed'], env: {} }]);
		expect(r.err).toContain('sync-pr: repo-rules baseline: exited with 2');
		expect(r.out).not.toContain('ignored');
		expect(r.github.created).toHaveLength(1);
	});

	test('peers and repo-rules together: peers first, then repo-rules', async () => {
		const { dir } = gitRepo({
			'.stack.jsonc': '{ "profile": "app", "with": ["peers", "repo-rules"] }',
			'package.json': NODE_PKG,
			'pnpm-lock.yaml': 'lockfileVersion: x\n',
			'.stack-peers-baseline.json': `${JSON.stringify({ version: 1, peers: [] }, null, '\t')}\n`,
		});
		const r = await runSyncPr(dir);
		expect(r.code).toBe(0);
		expect(r.journal.slice(-3)).toStrictEqual([HOOK, 'peers', call(dir)]);
	});

	test('a failed install: the mode is not called', async () => {
		const { dir } = mixedRepo();
		const r = await runSyncPr(
			dir,
			{},
			{
				run: (line) => (line.startsWith('pnpm install') ? 1 : undefined),
				repoRules: inProcessRepoRules,
			},
		);
		expect(r.code).toBe(1);
		expect(r.journal.some((l) => l.startsWith('repo-rules'))).toBe(false);
		expect(readFileSync(join(dir, FILE), 'utf8')).toBe(
			baseline({ 'src/fixed.ts': 1, 'src/grown.ts': 1 }),
		);
	});
});
