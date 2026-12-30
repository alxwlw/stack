// `stack-engine rollout`: the canon package and the workflow name, arguments and exit codes through runAuthor on temporary
// trees and as a process through the entry; GitHub is a fake port or a replaced fetch.
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { runAuthor } from './author.ts';
import { npmRegistry } from './release.ts';
import { ROOT } from './testkit.ts';
import {
	type Harness,
	harness,
	SECRETS,
	WORLD,
	type WorldInstallation,
} from './testkit-rollout.ts';

const NO_CANON = 'no canon package: packages/*/canon/settings.json not found';
const settings = (command: string) => JSON.stringify({ command });

// A canon repository: rollout reads only the command from the canon package. No cleanup needed: it is under the temp root of the test run.
function canonRepo(files: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), 'stack-rollout-repo-'));
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), content);
	}
	return root;
}

const repoOf = (command: string) =>
	canonRepo({ 'packages/canon/canon/settings.json': settings(command) });

async function rollout(
	h: Harness,
	env: NodeJS.ProcessEnv,
	argv: string[] = [],
	cwd = repoOf('stack'),
) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await runAuthor(
		{ argv: ['rollout', ...argv], env, cwd, engine: { name: 'e', version: '1.0.0' } },
		{
			print: (stream, line) => void (stream === 'out' ? out : err).push(line),
			publisher: npmRegistry,
			github: h.github,
		},
	);
	return { code, out, err };
}

const ONE = (workflow: string): WorldInstallation[] => [
	{ id: 1, repos: [{ fullName: 'acme/app', workflow }] },
];

describe('the workflow name comes from the canon command', () => {
	test.each([
		['acme', 'stack-sync.yml'],
		['stack', 'acme-sync.yml'],
	])(
		'a canon with the command %s, the repository has only %s: not a consumer, its own file is asked',
		async (command, has) => {
			const h = harness(ONE(has));
			const r = await rollout(h, { VERSION: '1.2.0', ...SECRETS }, [], repoOf(command));
			expect(r).toStrictEqual({
				code: 1,
				out: ['installations: 1, consumers: 0, dispatched: 0, failed: 0'],
				err: [],
			});
			expect(h.workflows).toStrictEqual([`asked:${command}-sync.yml`]);
		},
	);

	test('a repository with its own file: <command>-sync.yml is asked and dispatched, code 0', async () => {
		const h = harness(ONE('acme-sync.yml'));
		const r = await rollout(h, { VERSION: '1.2.0', ...SECRETS }, [], repoOf('acme'));
		expect(r.code).toBe(0);
		expect(h.workflows).toStrictEqual(['asked:acme-sync.yml', 'dispatched:acme-sync.yml']);
	});

	test('--list asks for the same file', async () => {
		const h = harness(ONE('acme-sync.yml'));
		const r = await rollout(h, SECRETS, ['--list'], repoOf('acme'));
		expect(r).toStrictEqual({
			code: 0,
			out: ['acme/app', 'installations: 1, consumers: 1, failed: 0'],
			err: [],
		});
		expect(h.workflows).toStrictEqual(['asked:acme-sync.yml']);
	});
});

describe('a refusal before the first request to GitHub', () => {
	test.each<[string, Record<string, string>, string | RegExp]>([
		['no canon package', { 'packages/a/package.json': '{}' }, NO_CANON],
		['no packages/', {}, NO_CANON],
		[
			'two canons',
			{
				'packages/a/canon/settings.json': settings('acme'),
				'packages/b/canon/settings.json': settings('acme'),
			},
			'two canon packages: packages/a, packages/b',
		],
		['settings.json is not JSON', { 'packages/a/canon/settings.json': '{' }, /JSON/],
		[
			'command does not pass COMMAND_NAME',
			{ 'packages/a/canon/settings.json': settings('Acme_1') },
			'packages/a/canon/settings.json: "command" is not a command name',
		],
	])('%s gives code 1, with --list too', async (_name, files, message) => {
		for (const argv of [[], ['--list']]) {
			const h = harness();
			const r = await rollout(h, { VERSION: '1.2.0', ...SECRETS }, argv, canonRepo(files));
			expect({ code: r.code, out: r.out, lines: r.err.length }).toStrictEqual({
				code: 1,
				out: [],
				lines: 1,
			});
			expect(r.err[0]).toMatch(message);
			expect(h.calls).toStrictEqual([]);
		}
	});

	test.each(['main', '', 'v1', undefined])('VERSION = %p gives code 1', async (version) => {
		const h = harness();
		const r = await rollout(h, { VERSION: version, ...SECRETS });
		expect(r).toStrictEqual({
			code: 1,
			out: [],
			err: [`not a version tag: "${version ?? ''}"`],
		});
		expect(h.calls).toStrictEqual([]);
	});

	test.each<[string[], string]>([
		[['--lst'], "Unknown option '--lst'. See stack-engine rollout --help"],
		[['extra'], 'unexpected argument "extra". See stack-engine rollout --help'],
		[['--list', 'extra'], 'unexpected argument "extra". See stack-engine rollout --help'],
		[['list'], 'unexpected argument "list". See stack-engine rollout --help'],
	])('%j is an unknown argument, code 2', async (argv, message) => {
		const h = harness();
		const r = await rollout(h, { VERSION: '1.2.3', ...SECRETS }, argv);
		expect(r).toStrictEqual({ code: 2, out: [], err: [message] });
		expect(h.calls).toStrictEqual([]);
	});

	test('--list with GITHUB_ACTIONS is refused, code 1', async () => {
		const h = harness();
		const r = await rollout(h, { ...SECRETS, GITHUB_ACTIONS: 'true' }, ['--list']);
		expect(r).toStrictEqual({
			code: 1,
			out: [],
			err: ['--list prints repository names and does not run in CI'],
		});
		expect(h.calls).toStrictEqual([]);
	});
});

test.each(['1.2.0', 'v1.2.0'])('VERSION = %s rolls out 1.2.0', async (version) => {
	const h = harness();
	expect((await rollout(h, { VERSION: version, ...SECRETS })).code).toBe(0);
	expect(h.dispatched.map((d) => d.version)).toStrictEqual(['1.2.0', '1.2.0']);
});

test('--list is a list, no arguments is a rollout', async () => {
	// A repeated --list is the same list: nothing is rolled out.
	for (const argv of [['--list'], ['--list', '--list']]) {
		const list = harness();
		expect(await rollout(list, SECRETS, argv)).toStrictEqual({
			code: 0,
			out: ['acme/app', 'other-org/app', 'installations: 2, consumers: 2, failed: 0'],
			err: [],
		});
		expect(list.dispatched).toEqual([]);
	}

	const sent = harness();
	const r = await rollout(sent, { VERSION: '1.2.3', ...SECRETS });
	expect(r).toStrictEqual({
		code: 0,
		out: ['installations: 2, consumers: 2, dispatched: 2, failed: 0'],
		err: [],
	});
	expect(sent.dispatched.map((d) => d.consumer.repo)).toEqual(['acme/app', 'other-org/app']);
});

test('code 1 when --list found a discovery failure or not a single consumer', async () => {
	const failing = harness(WORLD, {
		getInstallationToken: async (id) => {
			if (id === 2) throw new Error('boom');
			return `token-${id}`;
		},
	});
	const first = await rollout(failing, SECRETS, ['--list']);
	expect(first.code).toBe(1);
	expect(first.out).toEqual(['acme/app', 'installations: 2, consumers: 1, failed: 1']);

	const empty = await rollout(harness([]), SECRETS, ['--list']);
	expect(empty.code).toBe(1);
	expect(empty.out).toEqual(['installations: 0, consumers: 0, failed: 0']);
});

// The production assembly of the port and the output lives only in the entry process: we run `stack-engine rollout` from a canon
// repository as a subprocess with `--preload`, which replaces `fetch`. Env is built explicitly: the runner's secrets and
// GITHUB_STEP_SUMMARY do not leak in. The mode of the fake is `FAKE_MODE`.
const FAKE_FETCH = `globalThis.fetch = (async (input: string | URL | Request) => {
	const url = String(input);
	const mode = process.env.FAKE_MODE;
	const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
	if (url.includes('/app/installations?')) return json([{ id: 7, suspended_at: null }]);
	if (url.endsWith('/access_tokens')) return json({ token: 't' });
	if (url.includes('/installation/repositories')) {
		return json({
			total_count: 1,
			repositories: mode === 'none' ? [] : [{ full_name: 'acme/secret-internal-name', default_branch: 'main', archived: false, disabled: false }],
		});
	}
	if (url.endsWith('/actions/workflows/acme-sync.yml')) return json({ state: 'active' });
	if (url.endsWith('/dispatches')) {
		if (mode === 'dispatch500') return new Response('boom', { status: 500 });
		return mode === 'dispatch422' ? new Response('acme/secret-internal-name', { status: 422 }) : new Response(null, { status: 204 });
	}
	return new Response('unexpected ' + url, { status: 500 });
}) as typeof fetch;
`;

function runScript(env: Record<string, string>, args: string[] = []) {
	const dir = mkdtempSync(join(tmpdir(), 'stack-rollout-e2e-'));
	try {
		const preload = join(dir, 'fake-fetch.ts');
		writeFileSync(preload, FAKE_FETCH);
		const summary = join(dir, 'summary.md');
		const bin = join(ROOT, 'packages', 'engine', 'src', 'author-bin.mjs');
		const res = Bun.spawnSync([process.execPath, '--preload', preload, bin, 'rollout', ...args], {
			cwd: repoOf('acme'),
			env: { PATH: process.env.PATH ?? '', GITHUB_STEP_SUMMARY: summary, ...env },
			stdout: 'pipe',
			stderr: 'pipe',
		});
		let written = '';
		try {
			written = readFileSync(summary, 'utf8');
		} catch {
			// the summary was not created: the rollout did not reach printing the counters.
		}
		return {
			stdout: res.stdout.toString(),
			stderr: res.stderr.toString(),
			exitCode: res.exitCode,
			summary: written,
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function keys(): Record<string, string> {
	const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
	return {
		VERSION: 'v1.2.3',
		STACK_BOT_APP_ID: '42',
		STACK_BOT_PRIVATE_KEY: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
	};
}

test('stack-engine rollout as a process: production assembly, the counters in stdout and summary, code 0', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'ok' });
	const line = 'installations: 1, consumers: 1, dispatched: 1, failed: 0';
	expect(res.stdout).toContain(line);
	expect(res.summary).toContain(line);
	expect(res.exitCode).toBe(0);
});

test('stack-engine rollout as a process: dispatch answers 422: code 1, the counters are printed, the repository name is in neither stdout nor stderr', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'dispatch422' });
	expect(res.stdout).toContain('installations: 1, consumers: 1, dispatched: 0, failed: 1');
	expect(res.exitCode).toBe(1);
	expect(res.stdout + res.stderr).not.toContain('secret-internal-name');
});

test('stack-engine rollout as a process: no consumers give consumers: 0 and code 1', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'none' });
	expect(res.stdout).toContain('installations: 1, consumers: 0, dispatched: 0, failed: 0');
	expect(res.exitCode).toBe(1);
});

test('stack-engine rollout as a process: no secrets give a non-zero exit code', () => {
	const res = runScript({ VERSION: 'v1.2.3', FAKE_MODE: 'ok' });
	expect(res.stderr).toContain('are not set');
	expect(res.exitCode).not.toBe(0);
});

test('stack-engine rollout as a process: --list prints the names, /dispatches is not requested, code 0', () => {
	// The fake answers /dispatches with 500: a call would have turned the exit code red.
	const res = runScript({ ...keys(), FAKE_MODE: 'dispatch500' }, ['--list']);
	expect(res.stdout).toBe('acme/secret-internal-name\ninstallations: 1, consumers: 1, failed: 0\n');
	expect(res.exitCode).toBe(0);
});

test('stack-engine rollout as a process: --list with GITHUB_ACTIONS=true gives a non-zero code, the name is in neither stdout nor stderr', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'ok', GITHUB_ACTIONS: 'true' }, ['--list']);
	expect(res.exitCode).not.toBe(0);
	expect(res.stderr).toContain('does not run in CI');
	expect(res.stdout + res.stderr).not.toContain('secret-internal-name');
});
