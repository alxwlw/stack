// `stack-engine rollout`: пакет канона и имя workflow, аргументы и коды выхода функцией runAuthor на временных
// деревьях и процессом через вход; GitHub — фейковый порт или подменённый fetch.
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

// Репозиторий канона: rollout читает из пакета канона только команду. Убирать не нужно: корень прогона.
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

describe('имя workflow — из команды канона', () => {
	test.each([
		['acme', 'stack-sync.yml'],
		['stack', 'acme-sync.yml'],
	])(
		'канон с командой %s, в репозитории только %s — не потребитель, спрошен свой файл',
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

	test('репозиторий со своим файлом: спрошен и вызван <команда>-sync.yml, код 0', async () => {
		const h = harness(ONE('acme-sync.yml'));
		const r = await rollout(h, { VERSION: '1.2.0', ...SECRETS }, [], repoOf('acme'));
		expect(r.code).toBe(0);
		expect(h.workflows).toStrictEqual(['asked:acme-sync.yml', 'dispatched:acme-sync.yml']);
	});

	test('--list спрашивает тот же файл', async () => {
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

describe('отказ до первого запроса к GitHub', () => {
	test.each<[string, Record<string, string>, string | RegExp]>([
		['нет пакета канона', { 'packages/a/package.json': '{}' }, NO_CANON],
		['нет packages/', {}, NO_CANON],
		[
			'два канона',
			{
				'packages/a/canon/settings.json': settings('acme'),
				'packages/b/canon/settings.json': settings('acme'),
			},
			'two canon packages: packages/a, packages/b',
		],
		['settings.json не JSON', { 'packages/a/canon/settings.json': '{' }, /JSON/],
		[
			'command не проходит COMMAND_NAME',
			{ 'packages/a/canon/settings.json': settings('Acme_1') },
			'packages/a/canon/settings.json: "command" is not a command name',
		],
	])('%s — код 1, и с --list тоже', async (_name, files, message) => {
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

	test.each(['main', '', 'v1', undefined])('VERSION = %p — код 1', async (version) => {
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
	])('%j — неизвестный аргумент, код 2', async (argv, message) => {
		const h = harness();
		const r = await rollout(h, { VERSION: '1.2.3', ...SECRETS }, argv);
		expect(r).toStrictEqual({ code: 2, out: [], err: [message] });
		expect(h.calls).toStrictEqual([]);
	});

	test('--list при GITHUB_ACTIONS — отказ, код 1', async () => {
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

test.each(['1.2.0', 'v1.2.0'])('VERSION = %s — рассылается 1.2.0', async (version) => {
	const h = harness();
	expect((await rollout(h, { VERSION: version, ...SECRETS })).code).toBe(0);
	expect(h.dispatched.map((d) => d.version)).toStrictEqual(['1.2.0', '1.2.0']);
});

test('--list — список, без аргументов — рассылка', async () => {
	// Повторённый --list — тот же список: ничего не рассылается.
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

test('код 1, когда --list нашёл сбой обхода или ни одного потребителя', async () => {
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

// Боевая сборка порта и вывода — только в процессе входа: гоняем `stack-engine rollout` из репозитория канона
// подпроцессом с `--preload`, который подменяет `fetch`. Env собран явно: секреты и
// GITHUB_STEP_SUMMARY раннера не протекают. Режим фейка — `FAKE_MODE`.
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
			// summary не создан — рассылка не дошла до печати счётчиков.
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

test('stack-engine rollout процессом: боевая сборка — счётчики в stdout и summary, код 0', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'ok' });
	const line = 'installations: 1, consumers: 1, dispatched: 1, failed: 0';
	expect(res.stdout).toContain(line);
	expect(res.summary).toContain(line);
	expect(res.exitCode).toBe(0);
});

test('stack-engine rollout процессом: dispatch отвечает 422 — код 1, счётчики напечатаны, имени репозитория нет ни в stdout, ни в stderr', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'dispatch422' });
	expect(res.stdout).toContain('installations: 1, consumers: 1, dispatched: 0, failed: 1');
	expect(res.exitCode).toBe(1);
	expect(res.stdout + res.stderr).not.toContain('secret-internal-name');
});

test('stack-engine rollout процессом: потребителей нет — consumers: 0 и код 1', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'none' });
	expect(res.stdout).toContain('installations: 1, consumers: 0, dispatched: 0, failed: 0');
	expect(res.exitCode).toBe(1);
});

test('stack-engine rollout процессом: нет секретов — ненулевой код выхода', () => {
	const res = runScript({ VERSION: 'v1.2.3', FAKE_MODE: 'ok' });
	expect(res.stderr).toContain('are not set');
	expect(res.exitCode).not.toBe(0);
});

test('stack-engine rollout процессом: --list печатает имена, /dispatches не запрошен, код 0', () => {
	// Фейк отвечает на /dispatches 500: вызов покрасил бы код выхода.
	const res = runScript({ ...keys(), FAKE_MODE: 'dispatch500' }, ['--list']);
	expect(res.stdout).toBe('acme/secret-internal-name\ninstallations: 1, consumers: 1, failed: 0\n');
	expect(res.exitCode).toBe(0);
});

test('stack-engine rollout процессом: --list при GITHUB_ACTIONS=true — ненулевой код, имени нет ни в stdout, ни в stderr', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'ok', GITHUB_ACTIONS: 'true' }, ['--list']);
	expect(res.exitCode).not.toBe(0);
	expect(res.stderr).toContain('does not run in CI');
	expect(res.stdout + res.stderr).not.toContain('secret-internal-name');
});
