import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';

import { stringify } from 'yaml';

import { blockFile } from './block.ts';
import { type Canon, canonFor, type CanonSource } from './canon.ts';
import type { CanonPackage } from './canon-package.ts';
import type { SyncPrTexts } from './canon-settings.ts';
import { plan } from './check.ts';
import { type CommandPorts, type ExitCode, runCommand } from './command.ts';
import type { Drift } from './findings.ts';
import type { GuardrailRunner } from './guardrails-port.ts';
import type { GuardrailRun } from './guardrails-tool.ts';
import type { Line } from './output.ts';
import { ownPackages } from './own-packages.ts';
import type { PeersReader, PeersRun } from './peers.ts';
import { peersBaselineFile } from './peers.ts';
import type { Served } from './registry.ts';
import {
	loadRepo,
	type Read,
	RENOVATE_CONFIGS,
	type Repo,
	repoFromSnapshot,
	WORKSPACE_FILE,
} from './repo.ts';
import type { RepoRulesReader, RepoRulesRun } from './repo-rules.ts';
import type { GroupContext } from './rule-group.ts';
import {
	type GitHub,
	type NewPr,
	type OpenPr,
	publishChanges,
	type PublishOptions,
	type RunProcess,
	syncPr,
	type SyncPrOptions,
} from './sync-pr.ts';
import { TEST_SETTINGS, testSource } from './testkit-sources.ts';

// A private directory under the process tmpdir for a test that puts `TMPDIR: dir` into the environment of a group:
// listing the temporary directories then sees those of this test only, not of the neighbouring processes on the same
// host (CI runners share /tmp). The process itself is not touched; the directory is removed.
export function withTmpRoot<T>(fn: (dir: string) => T): T {
	const dir = mkdtempSync(join(tmpdir(), 'stack-private-tmp-'));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** The environment for the real adapters in tests: the process environment without GITHUB_*, with `over` on top. It
 *  reads the environment at the moment of the call: call it in a test or in beforeAll (after isolateGitConfig), not at the top level. */
export function testEnv(over: Record<string, string> = {}): NodeJS.ProcessEnv {
	const base = Object.entries(process.env).filter(([key]) => !key.startsWith('GITHUB_'));
	return { ...Object.fromEntries(base), ...over };
}

/** A directory with executable sh scripts and a PATH where it comes first. */
export function fakeBin(scripts: Record<string, string>): { path: string; env: { PATH: string } } {
	const path = mkdtempSync(join(tmpdir(), 'stack-bin-'));
	for (const [name, body] of Object.entries(scripts)) {
		writeFileSync(join(path, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(path, name), 0o755);
	}
	return { path, env: { PATH: `${path}:${process.env.PATH ?? ''}` } };
}

/** The root of the repository under test. In the stack repository the engine's sources (`dir`) sit three levels below
 *  it. Installed into node_modules they say nothing about the repository, so the root is then the nearest directory
 *  from `cwd` upwards that has a pnpm-workspace.yaml. */
export function repoRoot(dir: string, cwd: string): string {
	if (!dir.split(sep).includes('node_modules')) return join(dir, '..', '..', '..');
	for (let at = cwd; ; at = dirname(at)) {
		if (existsSync(join(at, WORKSPACE_FILE))) return at;
		if (dirname(at) === at) throw new Error(`testkit: no ${WORKSPACE_FILE} above ${cwd}`);
	}
}

// Tests run proto and moon from this root and read its pins.
export const ROOT: string = repoRoot(import.meta.dir, process.cwd());

// The canon for rule tests. The pins deliberately differ from the real pins of the canon: otherwise a constant
// hard-coded in a rule would go unnoticed (engines-node in deps.ts, packageManager in package-manager.ts).
export function testCanon(over: Partial<Canon> = {}): Canon {
	return {
		settings: TEST_SETTINGS,
		files: [],
		catalogs: {},
		pins: { node: '25.4.1', pnpm: '10.99.0' },
		rules: [],
		ownPackages: ownPackages(
			over.catalogs?.dev,
			{ name: '@test/stack', version: '0.0.0' },
			(over.settings ?? TEST_SETTINGS).ownPackages,
		),
		...over,
	};
}

// A handwritten pnpm-lock.yaml for a real `pnpm peers check --lockfile-only`: the invented decl@1.0.0 declares the
// peer ^2.0.0 while peer@1.0.0 is installed — one bad entry. No registry has either package, and pnpm reads the lock
// only, so the test runs offline.
export const UNMET_PEER_LOCK = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      decl:
        specifier: 1.0.0
        version: 1.0.0(peer@1.0.0)
      peer:
        specifier: 1.0.0
        version: 1.0.0

packages:

  decl@1.0.0:
    resolution: {integrity: sha512-AAAA}
    peerDependencies:
      peer: ^2.0.0

  peer@1.0.0:
    resolution: {integrity: sha512-BBBB}

snapshots:

  decl@1.0.0(peer@1.0.0):
    dependencies:
      peer: 1.0.0

  peer@1.0.0: {}
`;

// A package with a `catalog:<group>` reference to every entry of the canon catalogs: an entry without a reference is
// not needed. A name that devDependencies already takes with a reference to another group goes to peerDependencies.
// No entries, no file.
export function catalogRefsFiles({ catalogs }: Pick<Canon, 'catalogs'>): Record<string, string> {
	const devDependencies: Record<string, string> = {};
	const peerDependencies: Record<string, string> = {};
	for (const [group, entries] of Object.entries(catalogs)) {
		for (const name of Object.keys(entries)) {
			const section = Object.hasOwn(devDependencies, name) ? peerDependencies : devDependencies;
			section[name] = `catalog:${group}`;
		}
	}
	if (Object.keys(devDependencies).length === 0) return {};
	const pkg = { name: 'catalog-refs', devDependencies, peerDependencies };
	return { 'packages/catalog-refs/package.json': JSON.stringify(pkg) };
}

// A repository that agrees with the canon: the canon files, pnpm-workspace.yaml with its catalogs, package.json with
// packageManager on the pin, renovate.json5 with the preset. The rules a test does not touch stay silent.
// The references to the catalog entries are in a separate package (catalogRefsFiles): a test that replaces the root
// package.json does not lose them.
// If the canon itself places a Renovate config (any of the RENOVATE_CONFIGS names), no other one is added:
// a repository has one config, and its content comes from the canon.
export function canonRepoFiles(canon: Canon): Map<string, string> {
	const files = new Map<string, string>();
	for (const f of canon.files) {
		const block = f.strategy === 'block';
		files.set(f.dest, block ? blockFile(f.content, canon.settings.command) : f.content);
	}
	for (const [path, text] of Object.entries(catalogRefsFiles(canon))) files.set(path, text);
	// The release-age rule is on — the key already holds the value of the canon; it is off — there is no key.
	const minutes = canon.settings.rules['release-age']?.minutes;
	files.set(
		'pnpm-workspace.yaml',
		stringify({
			packages: ['packages/*'],
			catalogs: canon.catalogs,
			...(minutes === undefined ? {} : { minimumReleaseAge: minutes }),
			// The key is set — the canon's own packages are already in the exclude list if the entries rule is on.
			...(minutes !== undefined && canon.settings.rules['release-age-exclude'] !== undefined
				? { minimumReleaseAgeExclude: canon.ownPackages.map((p) => `${p.name}@${p.version}`) }
				: {}),
		}),
	);
	files.set(
		'package.json',
		JSON.stringify({ name: 'repo', packageManager: `pnpm@${canon.pins.pnpm}` }),
	);
	// The canon has the rule off — no Renovate config is written: there is nothing to check.
	const preset = canon.settings.rules['renovate-preset']?.preset;
	if (preset !== undefined && !canon.files.some((f) => RENOVATE_CONFIGS.includes(f.dest))) {
		files.set('renovate.json5', `{ extends: ['${preset}'] }\n`);
	}
	return files;
}

// A read error the way fs reports it: the message `<code>: <text>`, the field `code`.
export function ioError(code: string, message: string): Error {
	return Object.assign(new Error(`${code}: ${message}`), { code });
}

// canonRepoFiles + the edits of the test: a string is the text of the file, a Read is put as it is, null removes the file.
export function testRepo(canon: Canon, over: Record<string, string | Read | null> = {}): Repo {
	const snapshot = new Map<string, Read>();
	for (const [path, text] of canonRepoFiles(canon)) snapshot.set(path, { text });
	for (const [path, value] of Object.entries(over)) {
		if (value === null) snapshot.delete(path);
		else snapshot.set(path, typeof value === 'string' ? { text: value } : value);
	}
	return repoFromSnapshot(snapshot, peersBaselineFile(canon.settings.command));
}

// The context of a rule group for tests: the root '/r', an empty environment, the PR base skipped.
export function groupContext(repo: Repo, over: Partial<GroupContext> = {}): GroupContext {
	return {
		repoRoot: '/r',
		repo,
		env: {},
		prBase: { skipped: 'no --base outside GitHub Actions' },
		canon: testCanon(),
		...over,
	};
}

// The answer of repo-rules: the exit code and the report, serialized to stdout.
export const repoRulesRun = (code: number, report: unknown): RepoRulesRun => ({
	code,
	out: JSON.stringify(report),
	err: '',
});

// The pnpm port: records the directory of every call and returns the given run.
export function fakePeersReader(run: PeersRun): { read: PeersReader; calls: string[] } {
	const calls: string[] = [];
	return {
		read: (root) => {
			calls.push(root);
			return run;
		},
		calls,
	};
}

// The repo-rules port: records the argv and environment of every call, answers in turn; a call too many throws.
export function fakeRepoRulesReader(...runs: RepoRulesRun[]): {
	read: RepoRulesReader;
	calls: { argv: string[]; env: NodeJS.ProcessEnv }[];
} {
	const calls: { argv: string[]; env: NodeJS.ProcessEnv }[] = [];
	return {
		read: (argv, env) => {
			calls.push({ argv, env });
			const run = runs[calls.length - 1];
			if (run === undefined) throw new Error('one call too many of the repo-rules port');
			return run;
		},
		calls,
	};
}

// The guardrails port: the table key is "cmd argv…"; a row is a ready answer or a function of the cwd and environment
// of the call. The journal keeps the cwd and environment of every call; a call outside the table is recorded and throws.
export type GuardrailRow =
	| GuardrailRun
	| ((cwd: string | undefined, env: NodeJS.ProcessEnv) => GuardrailRun);

export interface GuardrailCall {
	cmd: string;
	argv: string[];
	cwd: string | undefined;
	env: NodeJS.ProcessEnv;
}

export function fakeGuardrailRunner(table: Record<string, GuardrailRow>): {
	run: GuardrailRunner;
	calls: GuardrailCall[];
} {
	const calls: GuardrailCall[] = [];
	return {
		run: (cmd, argv, cwd, env) => {
			calls.push({ cmd, argv, cwd, env });
			const hit = table[[cmd, ...argv].join(' ')];
			if (hit === undefined) throw new Error(`unexpected call: ${cmd} ${argv.join(' ')}`);
			return typeof hit === 'function' ? hit(cwd, env) : hit;
		},
		calls,
	};
}

// The only builder of a directory on disk: the key is a path from the root, nested directories are created.
export function repoDir(files: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), 'stack-repo-'));
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), content);
	}
	return dir;
}

// The drift plan of a directory on disk. Production code does not go this way: checkRepo and syncRepo read the repository themselves.
export function planRepo(repoRoot: string, canon: Canon): Drift[] {
	return plan(loadRepo(repoRoot, canon), canon);
}

// git without ports: the tests run the real binary. Returns stdout; a non-zero exit code throws with stderr.
export function git(dir: string, ...args: string[]): string {
	const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
	return r.stdout;
}

// A run of a pinned binary. ctx — status, signal, stdout and stderr for the second argument of expect.
export type ToolRun = { status: number | null; stdout: string; stderr: string; ctx: string };

export function runTool(
	bin: string,
	args: string[],
	cwd: string,
	env?: NodeJS.ProcessEnv,
): ToolRun {
	const r = spawnSync(bin, args, { cwd, encoding: 'utf8', env });
	if (r.error) throw new Error(`${bin}: did not start: ${r.error.message}`);
	const ctx = `status=${r.status} signal=${r.signal}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`;
	return { status: r.status, stdout: r.stdout, stderr: r.stderr, ctx };
}

// The path to the binary of a pin: the last non-empty line of stdout. In an agent environment proto prints NDJSON,
// and the path is in the message field of the last line. No binary — the test fails with the output of proto, it is not skipped.
export function protoBin(tool: string): string {
	const r = spawnSync('proto', ['bin', tool], { cwd: ROOT, encoding: 'utf8' });
	if (r.error) throw new Error(`proto bin ${tool}: ${r.error.message}`);
	let last = r.stdout
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l !== '')
		.at(-1);
	if (last?.startsWith('{')) {
		try {
			const message: unknown = (JSON.parse(last) as { message?: unknown }).message;
			if (typeof message === 'string') last = message;
		} catch {
			// not JSON: it stays as it is, existsSync below rejects it
		}
	}
	if (r.status !== 0 || !last || !existsSync(last)) {
		throw new Error(
			`proto bin ${tool}: no binary (status=${r.status})\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`,
		);
	}
	return last;
}

// JSON from stdout; if it does not parse — an Error with the text of the parse error and run.ctx.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- T names the type of the parsed JSON on the caller's side
export function toolJson<T>(run: ToolRun): T {
	try {
		return JSON.parse(run.stdout) as T;
	} catch (e) {
		throw new Error(
			`stdout is not JSON: ${e instanceof Error ? e.message : String(e)}\n${run.ctx}`,
			{
				cause: e,
			},
		);
	}
}

// The git configuration for the duration of a test file: the owner has commit.gpgsign=true globally, CI has no identity.
// Returns a function that restores the previous values.
export function isolateGitConfig(): () => void {
	const dir = mkdtempSync(join(tmpdir(), 'stack-gitconfig-'));
	const config = join(dir, 'gitconfig');
	writeFileSync(
		config,
		'[user]\n\tname = test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n',
	);
	const savedGlobal = process.env.GIT_CONFIG_GLOBAL;
	const savedNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
	process.env.GIT_CONFIG_GLOBAL = config;
	process.env.GIT_CONFIG_NOSYSTEM = '1';
	return () => {
		if (savedGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
		else process.env.GIT_CONFIG_GLOBAL = savedGlobal;
		if (savedNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
		else process.env.GIT_CONFIG_NOSYSTEM = savedNoSystem;
	};
}

// repoDir(files) under git: a commit of all files on main and a bare remote origin with that commit.
export function gitRepo(files: Record<string, string>): { dir: string; remote: string } {
	const dir = repoDir(files);
	const remote = mkdtempSync(join(tmpdir(), 'stack-remote-'));
	git(remote, 'init', '--bare');
	git(dir, 'init', '-b', 'main');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-m', 'base');
	git(dir, 'remote', 'add', 'origin', remote);
	git(dir, 'push', 'origin', 'main');
	return { dir, remote };
}

// A directory as actions/checkout leaves it in a PR job with fetch-depth 1: one commit, HEAD is the merge commit,
// there is no origin/<base>.
export function shallowPrCheckout(remote: string): string {
	const work = mkdtempSync(join(tmpdir(), 'stack-pr-'));
	git(work, 'init', '-b', 'main');
	git(work, 'remote', 'add', 'origin', `file://${remote}`);
	git(
		work,
		'fetch',
		'--no-tags',
		'--depth=1',
		'origin',
		'+refs/pull/1/merge:refs/remotes/pull/1/merge',
	);
	git(work, 'checkout', '--force', 'refs/remotes/pull/1/merge');
	return work;
}

// Helpers of the sync-pr tests: a fake GitHub port and a run of publishChanges.
export const PR_URL = 'https://github.com/acme/app/pull/1';

export function botPr(
	number: number,
	version: string,
	base = 'main',
	author = 'acme-bot[bot]',
): OpenPr {
	return {
		number,
		url: `https://github.com/acme/app/pull/${number}`,
		head: `stack/v${version}`,
		base,
		author,
	};
}

// open — the mutable list of open PRs: createPr adds its own, closePr removes the closed one.
export function fakeGitHub(
	over: Partial<GitHub> = {},
	initial: readonly OpenPr[] = [],
): {
	github: GitHub;
	calls: string[];
	created: NewPr[];
	closed: [number, string][];
	open: OpenPr[];
} {
	const calls: string[] = [];
	const created: NewPr[] = [];
	const closed: [number, string][] = [];
	const open: OpenPr[] = [...initial];
	const github: GitHub = {
		botUserId: () => {
			calls.push('botUserId');
			return Promise.resolve(42);
		},
		createPr: (pr) => {
			calls.push('createPr');
			created.push(pr);
			open.push({
				number: 100,
				url: PR_URL,
				head: pr.head,
				base: pr.base ?? '',
				author: 'acme-bot[bot]',
			});
			return Promise.resolve(PR_URL);
		},
		defaultBranch: () => {
			calls.push('defaultBranch');
			return Promise.resolve('main');
		},
		openPrs: () => {
			calls.push('openPrs');
			return Promise.resolve([...open]);
		},
		closePr: (number, comment) => {
			calls.push('closePr');
			closed.push([number, comment]);
			const i = open.findIndex((p) => p.number === number);
			if (i >= 0) open.splice(i, 1);
			return Promise.resolve();
		},
		...over,
	};
	return { github, calls, created, closed, open };
}

export function put(dir: string, path: string, content: string): void {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), content);
}

export async function run(
	opts: PublishOptions,
	github: GitHub,
	texts: SyncPrTexts = TEST_SETTINGS.syncPr,
): Promise<{ code: 0 | 1; out: string[]; err: string[] }> {
	const out: string[] = [];
	const err: string[] = [];
	const code = await publishChanges(opts, texts, github, (stream, line) =>
		(stream === 'out' ? out : err).push(line),
	);
	return { code, out, err };
}

export const opts = (dir: string, over: Partial<PublishOptions> = {}): PublishOptions => ({
	repoRoot: dir,
	version: '1.2.3',
	appSlug: 'acme-bot',
	command: TEST_SETTINGS.command,
	...over,
});

// A repository before init: package.json with engines on the real canon and an empty workspace.
export const BARE = {
	'package.json': '{ "name": "r", "engines": { "node": ">=26.8.1" } }',
	'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
};

// No added --repo: the passthrough and the repo-rules binary get the arguments as they are.
export async function spawnIn(cmd: string[], cwd: string) {
	const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, out, err };
}

export const HOOK = 'pnpm run stack:post-sync|VERSION=1.2.3';

export const NODE_PKG = JSON.stringify({ name: 'app', scripts: { 'stack:post-sync': 'true' } });

// The expected registry requests come from the canon of the source, not from a literal: the canon's own packages for its first profile.
export function served(source: CanonSource): string[] {
	return canonFor(source, {
		profile: source.settings.profiles[0] as string,
		with: [],
		exceptions: [],
	}).ownPackages.map((p) => `served ${p.name}@${p.version}`);
}

export async function runSyncPr(
	dir: string,
	over: Partial<SyncPrOptions> = {},
	handlers: {
		run?: (line: string) => number | undefined;
		served?: Served | ((name: string, version: string) => Served);
		github?: GitHub;
		peers?: PeersReader;
		repoRules?: RepoRulesReader;
	} = {},
) {
	const journal: string[] = [];
	const out: string[] = [];
	const err: string[] = [];
	const fake = fakeGitHub();
	const execute: RunProcess = (cmd, args, o) => {
		const line = `${cmd} ${args.join(' ')}`;
		journal.push(o.env?.VERSION ? `${line}|VERSION=${o.env.VERSION}` : line);
		return handlers.run?.(line) ?? 0;
	};
	const code = await syncPr(
		{
			repoRoot: dir,
			version: '1.2.3',
			appSlug: 'acme-bot',
			install: true,
			wait: { attempts: 2, intervalMs: 0 },
			source: testSource(),
			...over,
		},
		{
			run: execute,
			github: handlers.github ?? fake.github,
			registry: {
				has: (name, version) => {
					journal.push(`has ${name}@${version}`);
					return Promise.resolve(true);
				},
				served: (name, version) => {
					journal.push(`served ${name}@${version}`);
					const served = handlers.served ?? 'served';
					return Promise.resolve(typeof served === 'function' ? served(name, version) : served);
				},
			},
			print: (stream, line) => (stream === 'out' ? out : err).push(line),
			// The call of the pnpm port is visible in the journal; by default pnpm finds nothing.
			peers: (root) => {
				journal.push('peers');
				return handlers.peers?.(root) ?? { status: 0, signal: null, stdout: '{}', stderr: '' };
			},
			// The call of the repo-rules port is visible in the journal; by default the mode changes nothing.
			repoRules: (argv, env) => {
				journal.push(`repo-rules ${argv.join(' ')}`);
				return handlers.repoRules?.(argv, env) ?? { code: 0, out: '', err: '' };
			},
		},
	);
	return { code, journal, out, err, github: fake };
}

// Fake ports of the command function. The output piles up in lines. journal: `peers <root>`,
// `repo-rules <argv joined by spaces>`, `guardrails <root>` (a factory call), `github <root>` (a factory call),
// `<cmd> <args>` and `<cmd> <args>|VERSION=<v>` (the process port), `served <name>@<version>` (the registry).
// By default: peers — { status: 0, signal: null, stdout: '{}', stderr: '' }; repo-rules —
// { code: 0, out: '', err: '' }; a run of a Guardrails tool throws; a process — code 0; GitHub —
// fakeGitHub(); the registry — visible and serving. `over` replaces a port entirely.
export function fakeCommandPorts(over: Partial<CommandPorts> = {}): {
	ports: CommandPorts;
	lines: Line[];
	journal: string[];
	github: ReturnType<typeof fakeGitHub>;
} {
	const lines: Line[] = [];
	const journal: string[] = [];
	const github = fakeGitHub();
	const ports: CommandPorts = {
		print: (stream, text) => void lines.push({ stream, text }),
		peers: (root) => {
			journal.push(`peers ${root}`);
			return { status: 0, signal: null, stdout: '{}', stderr: '' };
		},
		repoRules: (argv) => {
			journal.push(`repo-rules ${argv.join(' ')}`);
			return { code: 0, out: '', err: '' };
		},
		guardrails: (root) => {
			journal.push(`guardrails ${root}`);
			return (cmd, argv) => {
				throw new Error(`a Guardrails tool was run without a fake port: ${cmd} ${argv.join(' ')}`);
			};
		},
		run: (cmd, args, o) => {
			const line = `${cmd} ${args.join(' ')}`;
			journal.push(o.env?.VERSION ? `${line}|VERSION=${o.env.VERSION}` : line);
			return 0;
		},
		github: (root) => {
			journal.push(`github ${root}`);
			return github.github;
		},
		registry: {
			has: () => Promise.resolve(true),
			served: (name, version) => {
				journal.push(`served ${name}@${version}`);
				return Promise.resolve('served');
			},
		},
		...over,
	};
	return { ports, lines, journal, github };
}

// The command in process on fake ports: dir is the cwd, the environment is opts.env only. out and err are the lines
// of their own channel, each with a newline, as a process would see them.
export async function runStack(
	args: string[],
	dir: string,
	opts: { env?: Record<string, string>; ports?: Partial<CommandPorts>; canon: CanonPackage },
): Promise<{
	code: ExitCode;
	out: string;
	err: string;
	lines: Line[];
	journal: string[];
	github: ReturnType<typeof fakeGitHub>;
}> {
	const { ports, lines, journal, github } = fakeCommandPorts(opts.ports);
	const code = await runCommand(
		{ argv: args, env: opts.env ?? {}, cwd: dir, canon: opts.canon, engineVersion: '9.9.9' },
		ports,
	);
	return { code, ...channels(lines), lines, journal, github };
}

// Every letter outside the Latin script: the command prints in English. Signs (`—`, `→`, `…`) are not letters.
export function nonLatin(text: string): string[] {
	return text.match(/(?!\p{Script=Latin})\p{L}/gu) ?? [];
}

// The lines of one channel in a row, each with a newline, as a process would see them.
export function channels(lines: readonly Line[]): { out: string; err: string } {
	const channel = (stream: Line['stream']) =>
		lines
			.filter((l) => l.stream === stream)
			.map((l) => `${l.text}\n`)
			.join('');
	return { out: channel('out'), err: channel('err') };
}
