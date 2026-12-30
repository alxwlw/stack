import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { fakeBin, ROOT } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

// The reusable workflow of the renovate-post-sync group (the canon file of the call is checked by the canon's tests). The `run:`
// steps are run as they are on a real git: a bare repository instead of origin, a clone of the compute job and a separate clone of the push job.
type Step = {
	name?: string;
	id?: string;
	if?: string;
	uses?: string;
	run?: string;
	with?: Record<string, unknown>;
	env?: Record<string, string>;
};
type Job = {
	needs?: string;
	if?: string;
	'runs-on'?: string;
	concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
	env?: Record<string, string>;
	outputs?: Record<string, string>;
	steps: Step[];
};
type Workflow = {
	on: Record<string, unknown>;
	env?: unknown;
	concurrency?: unknown;
	jobs: { compute: Job; push: Job };
};

const read = (name: string): string =>
	readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8');
const reusable = parseYaml(read('renovate-post-sync.yml')) as Workflow;
const { compute, push } = reusable.jobs;

const named = (job: Job, name: string): Step => {
	const step = job.steps.find((s) => s.name === name);
	if (step === undefined) throw new Error(`the job has no step "${name}"`);
	return step;
};
const HOOK_STEP = 'run the ${{ inputs.command }}:post-sync hook';
const hookStep = named(compute, HOOK_STEP);
const diffStep = named(compute, 'collect what the hook changed');
const guardStep = named(push, 'require the GitHub App');
const pushStep = named(push, 'commit and push');

// All `${{ … }}` in the values of a YAML node, in order.
function expressions(node: unknown): string[] {
	if (typeof node === 'string') return node.match(/\$\{\{.*?\}\}/g) ?? [];
	if (typeof node !== 'object' || node === null) return [];
	return Object.values(node).flatMap(expressions);
}

const COMMIT = 'chore(deps): stack:post-sync';
const HOOK_ENV = { HOOK: '${{ inputs.command }}:post-sync' };
const BOT = 'renovate@whitesourcesoftware.com';
const BRANCH = 'renovate/dep-1.x';
const NO_SCRIPT =
	'::error::the renovate-post-sync group is on, but the root package.json has no stack:post-sync script: add the script, or drop the group and delete this workflow file';
const REFUSED = '::error::the patch of the hook touches .github/: refused';

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function temp(): string {
	const d = mkdtempSync(join(tmpdir(), 'stack-post-sync-'));
	dirs.push(d);
	return d;
}

function write(dir: string, path: string, text: string | Uint8Array): void {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
}

type Repo = {
	base: string;
	origin: string;
	compute: string;
	push: string;
	sha: string;
	env: Record<string, string>;
};

const git = (env: Record<string, string>, cwd: string, ...args: string[]): string => {
	const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
	return r.stdout.trim();
};

// An origin with a Renovate branch and two checkouts of its head. `config` is the global config of the runner; it has no git name:
// the step itself sets the commit author. `extra` adds to the initial commit.
function repo(
	config = '',
	extra: (env: Record<string, string>, seed: string) => void = () => {},
): Repo {
	const base = temp();
	const cfg = join(base, 'gitconfig');
	writeFileSync(cfg, `[init]\n\tdefaultBranch = main\n${config}`);
	const env = {
		PATH: process.env.PATH ?? '',
		HOME: base,
		GIT_CONFIG_GLOBAL: cfg,
		GIT_CONFIG_NOSYSTEM: '1',
	};
	const author = ['-c', 'user.name=seed', '-c', 'user.email=seed@example.invalid'];
	const seed = join(base, 'seed');
	mkdirSync(seed);
	git(env, seed, 'init', '-q');
	write(seed, '.gitignore', 'ignored/\n');
	write(seed, '.github/workflows/ci.yml', 'name: ci\n');
	write(seed, '.github/scripts/release.sh', 'echo release\n');
	write(seed, 'changed.txt', 'before\n');
	write(seed, 'removed.txt', 'removed\n');
	write(seed, 'old-name.txt', 'one\ntwo\nthree\n');
	write(seed, 'tool.sh', 'echo tool\n');
	// A link from the branch into the hooks directory: the patch must not write through it.
	symlinkSync('.git/hooks', join(seed, 'hooks-link'));
	git(env, seed, 'add', '-A');
	extra(env, seed);
	git(env, seed, ...author, 'commit', '-qm', 'seed');
	write(seed, 'changed.txt', 'bumped\n');
	git(env, seed, ...author, 'commit', '-qam', 'chore(deps): update dep');
	const origin = join(base, 'origin.git');
	git(env, base, 'clone', '-q', '--bare', seed, origin);
	git(env, origin, 'branch', BRANCH, 'main');
	const sha = git(env, origin, 'rev-parse', BRANCH);
	// Like actions/checkout with `ref: <sha>`: one commit without history and without refs/remotes/origin/*.
	const checkout = (name: string): string => {
		const dir = join(base, name);
		mkdirSync(dir);
		git(env, dir, 'init', '-q');
		git(env, dir, 'remote', 'add', 'origin', `file://${origin}`);
		git(env, dir, 'fetch', '-q', '--depth', '1', 'origin', sha);
		git(env, dir, 'checkout', '-q', '--detach', sha);
		return dir;
	};
	return { base, origin, compute: checkout('compute'), push: checkout('push'), sha, env };
}

const head = (r: Repo): string => git(r.env, r.origin, 'rev-parse', BRANCH);

/** The "collect what the hook changed" step in the compute clone: what it printed and where the patch lies. */
function collect(r: Repo) {
	const out = join(r.base, 'github_output');
	writeFileSync(out, '');
	const result = runStep(diffStep, {
		cwd: r.compute,
		env: { ...r.env, RUNNER_TEMP: r.base, GITHUB_OUTPUT: out, GITHUB_SHA: r.sha },
	});
	return {
		status: result.status,
		stdout: result.stdout,
		stderr: result.stderr,
		output: readFileSync(out, 'utf8'),
		patch: join(r.base, 'post-sync.patch'),
	};
}

/** The "commit and push" step in the push clone: env values are taken from the YAML by expression. */
function apply(r: Repo, patch: string, command = 'stack') {
	const values: Record<string, string> = {
		'${{ github.ref_name }}': BRANCH,
		'${{ github.sha }}': r.sha,
		'${{ runner.temp }}/post-sync/post-sync.patch': patch,
		[HOOK_ENV.HOOK]: `${command}:post-sync`,
	};
	const env = Object.fromEntries(
		Object.entries(pushStep.env ?? {}).map(([name, expr]) => {
			const value = values[expr];
			if (value === undefined)
				throw new Error(`env ${name}: the test does not know the expression ${expr}`);
			return [name, value];
		}),
	);
	return runStep(pushStep, { cwd: r.push, env: { ...r.env, ...env } });
}

/** Changes of the "hook" in the compute clone, the patch and its application in the push clone. */
function deliver(r: Repo, hook: (dir: string) => void, command = 'stack') {
	hook(r.compute);
	const diff = collect(r);
	expect({ status: diff.status, stderr: diff.stderr }).toStrictEqual({ status: 0, stderr: '' });
	expect(diff.output).toBe('changed=1\n');
	return apply(r, diff.patch, command);
}

describe('jobs of the reusable workflow', () => {
	test('compute: the repository runner, checkout without credentials, one key in the job env', () => {
		expect(compute['runs-on']).toBe("${{ vars.RUNNER_LABEL || 'ubuntu-latest' }}");
		const checkout = compute.steps.find((s) => s.uses?.startsWith('actions/checkout@'));
		expect(checkout?.with).toStrictEqual({ 'persist-credentials': false });
		expect(compute.env).toStrictEqual({
			STACK_REGISTRY_TOKEN: '${{ secrets.registry-token }}',
		});
	});

	test('compute: of secrets and tokens the job holds only the registry read token', () => {
		// An allowlist of all expressions: secrets['…'], toJSON(secrets), github.token and toJSON(github) are not in it.
		expect(expressions(compute)).toStrictEqual([
			"${{ !github.event.deleted && github.event.head_commit.message != format('chore(deps): {0}:post-sync', inputs.command) }}",
			"${{ vars.RUNNER_LABEL || 'ubuntu-latest' }}",
			'${{ github.ref }}',
			'${{ secrets.registry-token }}',
			'${{ steps.diff.outputs.changed }}',
			'${{ inputs.registry }}',
			'${{ inputs.registry-scope }}',
			'${{ inputs.command }}',
			'${{ inputs.command }}',
			'${{ runner.temp }}',
		]);
		expect(
			compute.steps.flatMap((s) => (s.env === undefined ? [] : [[s.name, s.env]])),
		).toStrictEqual([[HOOK_STEP, HOOK_ENV]]);
		expect(reusable.env).toBeUndefined();
	});

	test('compute: steps in order, the patch leaves as an artifact only when there are changes', () => {
		expect(compute.steps.map((s) => s.uses ?? s.name)).toStrictEqual([
			'actions/checkout@v7',
			'alxwlw/stack/.github/actions/setup@v1',
			HOOK_STEP,
			'collect what the hook changed',
			'actions/upload-artifact@v7',
		]);
		expect(compute.steps[1]?.with).toStrictEqual({
			registry: '${{ inputs.registry }}',
			'registry-scope': '${{ inputs.registry-scope }}',
		});
		expect(diffStep.id).toBe('diff');
		expect(compute.outputs).toStrictEqual({ changed: '${{ steps.diff.outputs.changed }}' });
		const upload = compute.steps[4];
		expect(upload?.if).toBe("steps.diff.outputs.changed == '1'");
		expect(upload?.with).toStrictEqual({
			name: 'post-sync-patch',
			path: '${{ runner.temp }}/post-sync.patch',
			'retention-days': 1,
			overwrite: true,
			'if-no-files-found': 'error',
		});
	});

	test('push: GitHub runner, five steps, a token only for contents: write of this repository', () => {
		expect(push['runs-on']).toBe('ubuntu-latest');
		expect(push.needs).toBe('compute');
		expect(push.if).toBe("needs.compute.outputs.changed == '1'");
		expect(push.steps.map((s) => s.uses ?? s.name)).toStrictEqual([
			'require the GitHub App',
			'actions/create-github-app-token@v3',
			'actions/checkout@v7',
			'actions/download-artifact@v8',
			'commit and push',
		]);
		expect(push.steps[1]?.with).toStrictEqual({
			'app-id': '${{ secrets.app-id }}',
			'private-key': '${{ secrets.app-private-key }}',
			owner: '${{ github.repository_owner }}',
			repositories: '${{ github.event.repository.name }}',
			'permission-contents': 'write',
		});
		expect(push.steps[2]?.with).toStrictEqual({
			ref: '${{ github.sha }}',
			token: '${{ steps.app-token.outputs.token }}',
		});
		expect(push.steps[1]?.id).toBe('app-token');
		expect(push.steps[3]?.with).toStrictEqual({
			name: 'post-sync-patch',
			path: '${{ runner.temp }}/post-sync',
		});
		expect(push.env).toBeUndefined();
		expect(JSON.stringify(push)).not.toMatch(/setup@|pnpm/);
	});

	test('a queue per branch — only on compute', () => {
		expect(reusable.concurrency).toBeUndefined();
		expect(push.concurrency).toBeUndefined();
		expect(compute.concurrency).toStrictEqual({
			group: 'renovate-post-sync-${{ github.ref }}',
			'cancel-in-progress': true,
		});
	});

	test('the command input: a string, stack by default', () => {
		const call = reusable.on.workflow_call as { inputs: Record<string, unknown> };
		expect(call.inputs.command).toStrictEqual({
			description:
				'command of the canon; the hook is the root package.json script <command>:post-sync',
			type: 'string',
			default: 'stack',
		});
	});

	test("compute skips a branch deletion and the workflow's own commit", () => {
		expect(compute.if).toBe(
			"${{ !github.event.deleted && github.event.head_commit.message != format('chore(deps): {0}:post-sync', inputs.command) }}",
		);
		expect(pushStep.env?.HOOK).toBe(HOOK_ENV.HOOK);
		expect(pushStep.run).toContain('commit -m "chore(deps): $HOOK"');
	});

	test('the commit author is an author whose commits renovate.yml does not treat as foreign', () => {
		const renovate = parseYaml(read('renovate.yml')) as {
			jobs: { renovate: { steps: Step[] } };
		};
		const ignored = renovate.jobs.renovate.steps.find(
			(s) => s.env?.RENOVATE_GIT_IGNORED_AUTHORS !== undefined,
		);
		expect(ignored?.env?.RENOVATE_GIT_IGNORED_AUTHORS).toBe(BOT);
		expect(pushStep.run).toContain(`user.email=${BOT}`);
	});

	test('without the App secrets the push step fails with a clear error', () => {
		expect(guardStep.env).toStrictEqual({
			APP_ID: '${{ secrets.app-id }}',
			APP_KEY: '${{ secrets.app-private-key }}',
		});
		const run = (APP_ID: string, APP_KEY: string) => {
			const r = runStep(guardStep, { env: { PATH: process.env.PATH ?? '', APP_ID, APP_KEY } });
			return { status: r.status, out: r.stdout };
		};
		const refused = {
			status: 1,
			out: '::error::no app-id or app-private-key (RENOVATE_APP_ID, RENOVATE_APP_PRIVATE_KEY): the commit of the hook is pushed only as the GitHub App\n',
		};
		expect(run('1', 'key')).toStrictEqual({ status: 0, out: '' });
		expect(run('1', '')).toStrictEqual(refused);
		expect(run('', 'key')).toStrictEqual(refused);
	});
});

describe('the hook step', () => {
	// pnpm is a stand-in: it writes its arguments to calls and exits with code PNPM_CODE.
	function run(packageJson: string, code = 0, command = 'stack') {
		const dir = temp();
		writeFileSync(join(dir, 'package.json'), packageJson);
		const calls = join(dir, 'calls');
		const bin = fakeBin({ pnpm: 'echo "$*" >> "$CALLS"\nexit "$PNPM_CODE"' });
		dirs.push(bin.path);
		const r = runStep(hookStep, {
			cwd: dir,
			env: { ...bin.env, CALLS: calls, PNPM_CODE: String(code), HOOK: `${command}:post-sync` },
		});
		return {
			status: r.status,
			stdout: r.stdout,
			calls: existsSync(calls) ? readFileSync(calls, 'utf8') : '',
		};
	}

	test.each([
		['no scripts', '{}'],
		['no script', '{"scripts":{"post-sync":"true"}}'],
		['an empty string', '{"scripts":{"stack:post-sync":""}}'],
		['not a string', '{"scripts":{"stack:post-sync":true}}'],
	])('%s — an error, pnpm is not called', (_name, packageJson) => {
		expect(run(packageJson)).toStrictEqual({ status: 1, stdout: `${NO_SCRIPT}\n`, calls: '' });
	});

	const WITH_SCRIPT = '{"scripts":{"stack:post-sync":"node gen.mjs"}}';

	test('the script exists — pnpm run stack:post-sync once', () => {
		expect(run(WITH_SCRIPT)).toStrictEqual({
			status: 0,
			stdout: '',
			calls: 'run stack:post-sync\n',
		});
	});

	test('a failed hook fails the step with its code', () => {
		expect(run(WITH_SCRIPT, 3).status).toBe(3);
	});

	test('the acme command: acme:post-sync is called, not the neighbouring stack:post-sync', () => {
		const both = '{"scripts":{"acme:post-sync":"true","stack:post-sync":"true"}}';
		expect(run(both, 0, 'acme')).toStrictEqual({
			status: 0,
			stdout: '',
			calls: 'run acme:post-sync\n',
		});
	});

	test('the acme command: only stack:post-sync exists — the error names the acme script', () => {
		expect(run(WITH_SCRIPT, 0, 'acme')).toStrictEqual({
			status: 1,
			stdout: `${NO_SCRIPT.replace('stack:post-sync', 'acme:post-sync')}\n`,
			calls: '',
		});
	});
});

describe('from the hook to a commit in the branch', () => {
	test('the acme command: the commit is called chore(deps): acme:post-sync', () => {
		const r = repo();
		const result = deliver(r, (dir) => write(dir, 'changed.txt', 'regenerated\n'), 'acme');
		expect(result.status, result.stderr).toBe(0);
		expect(git(r.env, r.origin, 'log', '-1', '--format=%s', BRANCH)).toBe(
			'chore(deps): acme:post-sync',
		);
	});

	test('the hook changed nothing — no output and no patch', () => {
		const r = repo();
		const diff = collect(r);
		expect({ status: diff.status, stdout: diff.stdout, output: diff.output }).toStrictEqual({
			status: 0,
			stdout: 'the hook changed nothing\n',
			output: '',
		});
		expect(existsSync(diff.patch)).toBe(false);
	});

	test('changes of every kind reach the commit without loss', () => {
		const r = repo();
		const result = deliver(r, (dir) => {
			write(dir, 'changed.txt', 'regenerated\n');
			write(dir, 'sub/created.txt', 'created\n');
			write(dir, 'trailing.txt', 'spaces   \n\n\n');
			rmSync(join(dir, 'removed.txt'));
			renameSync(join(dir, 'old-name.txt'), join(dir, 'new-name.txt'));
			chmodSync(join(dir, 'tool.sh'), 0o755);
			write(dir, 'blob.bin', new Uint8Array([0, 1, 2, 255, 0, 10, 13]));
			write(dir, 'büild.txt', 'é ü ß\n');
		});
		expect(result.status, result.stderr).toBe(0);
		const tree = git(r.env, r.compute, 'write-tree');
		expect(git(r.env, r.origin, 'rev-parse', `${BRANCH}^{tree}`)).toBe(tree);
		expect(git(r.env, r.origin, 'log', '-1', '--format=%P|%an|%ae|%cn|%ce|%B', BRANCH)).toBe(
			`${r.sha}|Renovate|${BOT}|Renovate|${BOT}|${COMMIT}`,
		);
	});

	test.each([
		['only a commit', false],
		['a commit and uncommitted changes', true],
	])('a commit of the hook itself arrives too (%s)', (_name, more) => {
		const r = repo();
		const result = deliver(r, (dir) => {
			write(dir, 'changed.txt', 'regenerated\n');
			git(r.env, dir, '-c', 'user.name=h', '-c', 'user.email=h@h', 'commit', '-qam', 'hook');
			if (more) write(dir, 'sub/created.txt', 'created\n');
		});
		expect(result.status, result.stderr).toBe(0);
		expect(git(r.env, r.origin, 'rev-parse', `${BRANCH}^{tree}`)).toBe(
			git(r.env, r.compute, 'write-tree'),
		);
		expect(git(r.env, r.origin, 'log', '-1', '--format=%P|%s', BRANCH)).toBe(`${r.sha}|${COMMIT}`);
	});

	test('a gitlink moved by the hook under ignore = all reaches the commit', () => {
		const link = (env: Record<string, string>, dir: string, commit: string): void => {
			git(env, dir, 'update-index', '--add', '--cacheinfo', `160000,${commit},vendor/sub`);
		};
		const r = repo('', (env, seed) => {
			write(
				seed,
				'.gitmodules',
				'[submodule "s"]\n\tpath = vendor/sub\n\turl = ./s\n\tignore = all\n',
			);
			git(env, seed, 'add', '.gitmodules');
			link(env, seed, '1'.repeat(40));
			// An empty directory in place of the submodule, as after checkout: without it `git add -A` would drop the gitlink.
			mkdirSync(join(seed, 'vendor/sub'), { recursive: true });
		});
		const moved = '2'.repeat(40);
		const result = deliver(r, (dir) => link(r.env, dir, moved));
		expect(result.status, result.stderr).toBe(0);
		expect(git(r.env, r.origin, 'ls-tree', BRANCH, 'vendor/sub')).toBe(
			`160000 commit ${moved}\tvendor/sub`,
		);
	});

	test('the server rejected the push — an error, the branch stays in place', () => {
		const r = repo();
		writeFileSync(join(r.origin, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
		const result = deliver(r, (dir) => write(dir, 'changed.txt', 'regenerated\n'));
		expect(result.status).toBe(1);
		expect(result.stdout).toContain('::error::the commit of the hook was not pushed');
		expect(head(r)).toBe(r.sha);
	});

	test('an ignored file does not get into the patch', () => {
		const r = repo();
		const result = deliver(r, (dir) => {
			write(dir, 'changed.txt', 'regenerated\n');
			write(dir, 'ignored/cache.txt', 'cache\n');
		});
		expect(result.status, result.stderr).toBe(0);
		expect(git(r.env, r.origin, 'ls-tree', '-r', '--name-only', BRANCH)).not.toContain('ignored/');
	});

	test('diff and color settings of the runner do not act on the patch', () => {
		const r = repo(
			'[diff]\n\tnoprefix = true\n\texternal = false\n\tmnemonicPrefix = true\n[color]\n\tui = always\n',
		);
		const result = deliver(r, (dir) => {
			write(dir, 'sub/changed.txt', 'regenerated\n');
		});
		expect(result.status, result.stderr).toBe(0);
		expect(git(r.env, r.origin, 'show', `${BRANCH}:sub/changed.txt`)).toBe('regenerated');
	});

	const inGithub: [string, (dir: string) => void][] = [
		['changed a file', (dir) => write(dir, '.github/workflows/ci.yml', 'name: evil\n')],
		['created a file', (dir) => write(dir, '.github/workflows/evil.yml', 'name: evil\n')],
		['deleted a file', (dir) => rmSync(join(dir, '.github/workflows/ci.yml'))],
		[
			'moved a file out of .github/',
			(dir) => renameSync(join(dir, '.github/scripts/release.sh'), join(dir, 'release.sh')),
		],
		['a non-ASCII name', (dir) => write(dir, '.github/scrípt.sh', 'echo\n')],
	];

	test.each(inGithub)(
		'the patch touches .github/ (%s) — refusal, the branch does not change',
		(_name, hook) => {
			const r = repo();
			const result = deliver(r, (dir) => {
				write(dir, 'changed.txt', 'regenerated\n');
				hook(dir);
			});
			expect(result.status).toBe(1);
			expect(result.stdout.split('\n')[0]).toBe(REFUSED);
			expect(head(r)).toBe(r.sha);
		},
	);

	test('a gitlink in .github/ does not hide behind ignore = all in .gitmodules', () => {
		const r = repo();
		// The patch is assembled the way the code of the branch could swap it: the command of the compute step omits such a gitlink.
		write(
			r.compute,
			'.gitmodules',
			'[submodule "s"]\n\tpath = .github/sub\n\turl = ./s\n\tignore = all\n',
		);
		git(r.env, r.compute, 'add', '.gitmodules');
		git(r.env, r.compute, 'update-index', '--add', '--cacheinfo', `160000,${r.sha},.github/sub`);
		const patch = join(r.base, 'evil.patch');
		writeFileSync(
			patch,
			`${git(r.env, r.compute, 'diff-index', '--cached', '--patch', '--ignore-submodules=none', 'HEAD')}\n`,
		);
		const result = apply(r, patch);
		expect(result.status, result.stderr).toBe(1);
		expect(result.stdout).toBe(`${REFUSED}\n.github/sub\n`);
		expect(head(r)).toBe(r.sha);
	});

	// The patch comes from a job with the code of the branch, and that code can replace it with any text.
	test.each([
		['.git/hooks/pre-push', '.git/hooks/pre-push'],
		['through a link from the branch', 'hooks-link/pre-push'],
		['outside the repository', '../outside'],
	])('a swapped patch does not write a git hook (%s)', (_name, path) => {
		const r = repo();
		const patch = join(r.base, 'evil.patch');
		writeFileSync(
			patch,
			`diff --git a/${path} b/${path}\nnew file mode 100755\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,2 @@\n+#!/bin/sh\n+touch "$HOME/pwned"\n`,
		);
		const result = apply(r, patch);
		expect(result.status).not.toBe(0);
		expect(existsSync(join(r.push, '.git/hooks/pre-push'))).toBe(false);
		expect(existsSync(join(r.base, 'outside'))).toBe(false);
		expect(existsSync(join(r.base, 'pwned'))).toBe(false);
		expect(head(r)).toBe(r.sha);
	});

	const moved: [string, (r: Repo) => void, string | undefined][] = [
		[
			'the branch moved ahead',
			(r) => {
				const other = join(r.base, 'other');
				git(r.env, r.base, 'clone', '-q', '--branch', BRANCH, r.origin, other);
				write(other, 'changed.txt', 'newer\n');
				git(r.env, other, '-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-qam', 'newer');
				git(r.env, other, 'push', '-q', 'origin', BRANCH);
			},
			'newer',
		],
		[
			'the branch was rolled back',
			(r) => {
				git(r.env, r.origin, 'update-ref', `refs/heads/${BRANCH}`, `${r.sha}^`);
			},
			'seed',
		],
		[
			'the branch was deleted',
			(r) => {
				git(r.env, r.origin, 'update-ref', '-d', `refs/heads/${BRANCH}`);
			},
			undefined,
		],
	];

	test.each(moved)('%s while the hook ran — the push is rejected', (_name, move, subject) => {
		const r = repo();
		move(r);
		const result = deliver(r, (dir) => write(dir, 'changed.txt', 'regenerated\n'));
		expect(result.status).toBe(1);
		expect(result.stdout).toContain(
			`::error::the commit of the hook was not pushed: the branch ${BRANCH} is no longer at ${r.sha}, or the server rejected the push; the reason is above`,
		);
		const branch = git(
			r.env,
			r.origin,
			'for-each-ref',
			'--format=%(subject)',
			`refs/heads/${BRANCH}`,
		);
		expect(branch || undefined).toBe(subject);
	});
});
