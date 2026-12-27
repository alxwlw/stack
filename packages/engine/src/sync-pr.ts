import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type Canon, canonFor, type CanonSource } from './canon.ts';
import { syncPrText, type SyncPrTexts } from './canon-settings.ts';
import { syncRepo } from './check.ts';
import { readStackConfig, StackConfigError } from './config.ts';
import { postSyncScript, syncBranch, syncBranchVersion } from './names.ts';
import { type Print, printLines, syncOutput } from './output.ts';
import type { PeersReader } from './peers.ts';
import { peersBaseline } from './peers-baseline.ts';
import { type Registry, type WaitOptions, waitVisible } from './registry.ts';
import { repoRulesDropFixed, repoRulesDropFixedCall, type RepoRulesReader } from './repo-rules.ts';

export interface NewPr {
	head: string;
	base?: string;
	title: string;
	body: string;
}

export interface OpenPr {
	number: number;
	url: string;
	head: string; // headRefName
	base: string; // baseRefName
	author: string; // login; for a GitHub App `<slug>[bot]`, for a PR without an author ''
}

// The GitHub port. The production adapter is gh; tests use a literal.
export interface GitHub {
	botUserId(slug: string): Promise<number>;
	createPr(pr: NewPr): Promise<string>; // URL of the created PR
	defaultBranch(): Promise<string>;
	openPrs(): Promise<OpenPr[]>; // all open PRs of the repository
	closePr(number: number, comment: string): Promise<void>; // close with a comment; leaves the branch
}

export interface PublishOptions {
	repoRoot: string;
	version: string;
	base?: string;
	appSlug: string;
	command: string; // the canon command: the sync branch is named after it
}

// The PR body from the template of the canon settings; `{files}` is lines `- <path>\n` in a row, the engine sets the
// line format.
export function prBody(texts: SyncPrTexts, version: string, files: readonly string[]): string {
	return syncPrText(texts, 'body', { version, files: files.map((f) => `- ${f}\n`).join('') });
}

interface GitResult {
	ok: boolean;
	stdout: string;
	stderr: string;
}

// The child process environment without GH_TOKEN: only gh needs the token. The consumer's git hooks and dependency
// scripts run foreign code and get no token (sync.yml gives it only to the step that runs the command; git, proto,
// pnpm and the hook get none).
export function withoutGhToken(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const rest = { ...env };
	delete rest.GH_TOKEN;
	return rest;
}

// The consumer's hooks (`pnpm install` sets them) neither fail nor block the sync PR: the result is checked by the
// consumer's CI on the PR. `-c` on the command line beats `core.hooksPath` from `.git/config`, and with hooksPath set
// `.git/hooks` is not read at all.
function runGit(cwd: string, args: readonly string[]): GitResult {
	const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
		cwd,
		encoding: 'utf8',
		maxBuffer: 1 << 30,
		env: withoutGhToken(process.env),
	});
	const stderr = r.error ? r.error.message : r.stderr;
	return { ok: r.status === 0 && !r.error, stdout: r.stdout, stderr: stderr.trimEnd() };
}

// `XY path` records separated by NUL; for R/C the original path follows. git does not print ignored files.
function changedFiles(repoRoot: string): string[] {
	const r = runGit(repoRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
	if (!r.ok) throw new Error(r.stderr);
	const fields = r.stdout.split('\0');
	const files: string[] = [];
	for (let i = 0; i < fields.length; i++) {
		const entry = fields[i] as string;
		if (entry === '') continue;
		files.push(entry.slice(3));
		if (/[RC]/.test(entry.slice(0, 2))) {
			const from = fields[++i];
			if (from) files.push(from);
		}
	}
	return [...new Set(files)];
}

const message = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

// The bot's PRs from `<command>/v<X.Y.Z>` branches strictly older than version with the same base; input order is kept.
// The branch is checked first: a PR with a foreign or broken branch is out of the rule, whatever the other fields say.
export function stalePrs(
	prs: readonly OpenPr[],
	opts: { command: string; version: string; base: string; bot: string },
): OpenPr[] {
	return prs.filter((pr) => {
		// gh may hand a PR without a branch name: such a PR is not ours.
		const version = pr.head ? syncBranchVersion(opts.command, pr.head) : undefined;
		return (
			version !== undefined &&
			pr.author === opts.bot &&
			pr.base === opts.base &&
			Bun.semver.order(version, opts.version) < 0
		);
	});
}

// Closes stale PRs in order: close with a comment, then delete the branch. The first error stops.
// The branch is left alone while a PR we do not close is open on it (another base).
async function closeStale(
	repoRoot: string,
	github: GitHub,
	print: Print,
	prs: readonly OpenPr[],
	stale: readonly OpenPr[],
	comment: string,
): Promise<0 | 1> {
	for (const pr of stale) {
		try {
			await github.closePr(pr.number, comment);
		} catch (error) {
			print('err', `sync-pr: closing PR ${pr.url} failed: ${message(error)}`);
			return 1;
		}
		const other = prs.find((p) => p.head === pr.head && !stale.some((s) => s.number === p.number));
		if (!other) {
			const r = runGit(repoRoot, ['push', 'origin', '--delete', pr.head]);
			if (!r.ok) {
				print('err', `sync-pr: git push --delete ${pr.head} failed: ${r.stderr}`);
				return 1;
			}
		}
		print(
			'out',
			other
				? `closed PR ${pr.url} (${pr.head} kept: ${other.url} is open on it)`
				: `closed PR ${pr.url} (${pr.head})`,
		);
	}
	return 0;
}

// Everything after the install and the hook: the list of changed files, the default branch, the bot user, the branch,
// commit, force-push, PR and closing the PRs of older versions.
export async function publishChanges(
	opts: PublishOptions,
	texts: SyncPrTexts,
	github: GitHub,
	print: Print,
): Promise<0 | 1> {
	const { repoRoot, version, appSlug, command } = opts;
	const branch = syncBranch(command, version);
	const title = syncPrText(texts, 'title', { version });
	const bot = `${appSlug}[bot]`;

	let files: string[];
	try {
		files = changedFiles(repoRoot);
	} catch (error) {
		print('err', `sync-pr: git status failed: ${message(error)}`);
		return 1;
	}

	let base: string;
	try {
		base = opts.base || (await github.defaultBranch());
	} catch (error) {
		print('err', `sync-pr: default branch lookup failed: ${message(error)}`);
		return 1;
	}

	const listOpen = async (): Promise<OpenPr[] | undefined> => {
		try {
			return await github.openPrs();
		} catch (error) {
			print('err', `sync-pr: listing open PRs failed: ${message(error)}`);
			return undefined;
		}
	};

	if (files.length === 0) {
		print('out', 'canon already applied, nothing to commit');
		const prs = await listOpen();
		if (!prs) return 1;
		return closeStale(
			repoRoot,
			github,
			print,
			prs,
			stalePrs(prs, { command, version, base, bot }),
			syncPrText(texts, 'upToDateComment', { version, base }),
		);
	}

	let id: number;
	try {
		id = await github.botUserId(appSlug);
	} catch (error) {
		print('err', `sync-pr: bot user lookup failed: ${message(error)}`);
		return 1;
	}

	const steps: [string, string[]][] = [
		['checkout', ['checkout', '-B', branch]],
		['add', ['add', '-A']],
		[
			'commit',
			[
				'-c',
				`user.name=${bot}`,
				'-c',
				`user.email=${id}+${bot}@users.noreply.github.com`,
				'commit',
				'-m',
				title,
			],
		],
		['push', ['push', '--force', 'origin', branch]],
	];
	for (const [name, args] of steps) {
		const r = runGit(repoRoot, args);
		if (!r.ok) {
			print('err', `sync-pr: git ${name} failed: ${r.stderr}`);
			return 1;
		}
	}
	print('out', `pushed ${branch}`);

	const prs = await listOpen();
	if (!prs) return 1;
	let url = prs.find((p) => p.head === branch && p.base === base)?.url;
	if (url) {
		print('out', `updated PR ${url}`);
	} else {
		try {
			url = await github.createPr({
				head: branch,
				base,
				title,
				body: prBody(texts, version, files),
			});
		} catch (error) {
			print('err', `sync-pr: creating the PR failed: ${message(error)}`);
			return 1;
		}
		print('out', `opened PR ${url}`);
	}

	return closeStale(
		repoRoot,
		github,
		print,
		prs,
		stalePrs(prs, { command, version, base, bot }),
		syncPrText(texts, 'closeComment', { version, url }),
	);
}

// The process port: exit code; the process output goes to the job log (the production adapter inherits stdio).
export type RunProcess = (
	cmd: string,
	args: readonly string[],
	opts: { cwd: string; env?: Readonly<Record<string, string>> },
) => number;

// The command comes from the canon source, not from the caller.
export interface SyncPrOptions extends Omit<PublishOptions, 'command'> {
	install: boolean;
	wait: WaitOptions;
	source: CanonSource;
}

export interface SyncPrPorts {
	run: RunProcess;
	github: GitHub;
	registry: Registry;
	print: Print;
	peers: PeersReader;
	repoRules: RepoRulesReader;
}

// Insurance: the canon release waited for the registry before the rollout, but a consumer's runner may see it later.
// The number of attempts is named in docs/release.md, a test checks it.
export const SYNC_PR_WAIT: WaitOptions = { attempts: 12, intervalMs: 10_000 };

class StepFailed extends Error {}

// The fixed records of the repo-rules baseline go into the same commit: the rules run in process and read the sources,
// so the mode is run even without package.json and without an install. It records no growth and no new violations,
// and its code does not change the result: what stays unresolved is shown by check in the CI of the sync PR.
// This function checks the group.
function dropFixedRepoRules(
	repoRoot: string,
	canon: Canon,
	repoRules: RepoRulesReader,
	print: Print,
): void {
	if (!canon.rules.includes('repo-rules')) return;
	const r = repoRulesDropFixed(repoRules(repoRulesDropFixedCall(repoRoot), {}));
	for (const line of r.out) print('out', line);
	for (const line of r.err) print('err', `sync-pr: repo-rules baseline: ${line}`);
}

// sync in process, waiting for the registry, proto install, pnpm install, dedupe, the post-sync hook, the peers
// and repo-rules baselines, then publishChanges. dedupe comes before the hook and the peers baseline: both read the
// lockfile that is committed.
export async function syncPr(opts: SyncPrOptions, ports: SyncPrPorts): Promise<0 | 1 | 2> {
	const { repoRoot, version } = opts;
	const { run, print } = ports;
	const { command, syncPr: texts } = opts.source.settings;
	const published: PublishOptions = { ...opts, command };
	const postSync = postSyncScript(command);
	try {
		let canon: Canon;
		try {
			const cfg = readStackConfig(repoRoot, opts.source.settings);
			canon = canonFor(opts.source, cfg);
			printLines(print, syncOutput(syncRepo(repoRoot, canon, cfg.exceptions)));
		} catch (error) {
			if (error instanceof StackConfigError) {
				print('err', error.message);
				return 2;
			}
			throw error;
		}

		const pkgPath = join(repoRoot, 'package.json');
		if (!existsSync(pkgPath)) {
			dropFixedRepoRules(repoRoot, canon, ports.repoRules, print);
			return await publishChanges(published, texts, ports.github, print);
		}

		let hook = false;
		try {
			const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
				scripts?: Record<string, unknown>;
			} | null;
			const script = pkg?.scripts?.[postSync];
			hook = typeof script === 'string' && script !== '';
		} catch (error) {
			print('err', `sync-pr: package.json does not parse: ${message(error)}`);
			return 1;
		}

		if (opts.install) {
			await waitVisible(canon.ownPackages, ports.registry, opts.wait);
		}

		const step = (cmd: string, args: string[], env?: Record<string, string>): void => {
			const code = run(cmd, args, env ? { cwd: repoRoot, env } : { cwd: repoRoot });
			if (code !== 0) throw new StepFailed(`\`${cmd} ${args.join(' ')}\` exited with ${code}`);
		};
		step('proto', ['install']);
		if (opts.install) {
			step('pnpm', ['install', '--no-frozen-lockfile']);
			step('pnpm', ['dedupe']);
		}
		if (hook) step('pnpm', ['run', postSync], { VERSION: version });

		// A new lock may have fixed records of the peers group baseline: they go into the same commit, otherwise the CI
		// of the sync PR would go red on stale-peer-baseline. No new records are added, and the code does not change the
		// result: both new records and a pnpm failure will be shown by check in the CI of the sync PR.
		// peersBaseline checks the group.
		const peers = peersBaseline(repoRoot, canon, 'drop-fixed', ports.peers);
		for (const line of peers.out) print('out', line);
		for (const line of peers.err) print('err', `sync-pr: peers baseline: ${line}`);

		dropFixedRepoRules(repoRoot, canon, ports.repoRules, print);
		return await publishChanges(published, texts, ports.github, print);
	} catch (error) {
		print('err', `sync-pr: ${message(error)}`);
		return 1;
	}
}
