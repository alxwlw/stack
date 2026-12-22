import { createVerify, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'bun:test';

import {
	consoleOutput,
	type Consumer,
	discover,
	DISPATCH_WORKFLOW,
	dispatchRequest,
	dispatchSync,
	exitCode,
	getInstallations,
	getInstallationToken,
	getRepositories,
	type GitHubApi,
	githubApi,
	isSyncActive,
	listConsumers,
	readWavePlan,
	type RolloutOutput,
	run,
	runRollout,
	signAppJwt,
	splitWaves,
} from './rollout.ts';

interface WorldRepo {
	fullName: string;
	defaultBranch?: string;
	archived?: boolean;
	disabled?: boolean;
	/** Состояние workflow: по умолчанию active. */
	active?: boolean;
}

interface WorldInstallation {
	id: number;
	suspended?: boolean;
	repos: WorldRepo[];
}

const WORLD: WorldInstallation[] = [
	{ id: 1, repos: [{ fullName: 'acme/app', defaultBranch: 'main' }] },
	{ id: 2, repos: [{ fullName: 'other-org/app', defaultBranch: 'dev' }] },
];

interface Harness {
	calls: string[];
	logs: string[];
	summaries: string[];
	github: GitHubApi;
	out: RolloutOutput;
	dispatched: { consumer: Consumer; version: string }[];
	args: string[];
}

// Фейковый порт: мир описан установками и их репозиториями, каждый вызов пишется в журнал, сеть не
// трогается. Токен установки — `token-<id>`: видно, что репозиторий вызван токеном своей установки.
function harness(world: WorldInstallation[] = WORLD, overrides: Partial<GitHubApi> = {}): Harness {
	const byToken = (token: string) => world.find((i) => `token-${i.id}` === token);
	const h: Harness = {
		calls: [],
		logs: [],
		summaries: [],
		dispatched: [],
		args: [],
		github: {
			signAppJwt: (appId, key) => {
				h.calls.push('signAppJwt');
				h.args.push(`sign:${appId}:${key}`);
				return 'jwt';
			},
			getInstallations: async () => {
				h.calls.push('getInstallations');
				return world.map((i) => ({ id: i.id, suspended: i.suspended === true }));
			},
			getInstallationToken: async (id, jwt) => {
				h.calls.push(`getInstallationToken:${id}`);
				h.args.push(`token:${id}:${jwt}`);
				return `token-${id}`;
			},
			getRepositories: async (token) => {
				h.calls.push(`getRepositories:${token}`);
				return (byToken(token)?.repos ?? []).map((r) => ({
					fullName: r.fullName,
					defaultBranch: r.defaultBranch ?? 'main',
					archived: r.archived === true,
					disabled: r.disabled === true,
				}));
			},
			isSyncActive: async (repo, token) => {
				h.calls.push(`isSyncActive:${repo}:${token}`);
				return byToken(token)?.repos.find((r) => r.fullName === repo)?.active !== false;
			},
			dispatchSync: async (consumer, version) => {
				h.calls.push(`dispatchSync:${consumer.repo}`);
				h.dispatched.push({ consumer, version });
			},
			...overrides,
		},
		out: { log: (l) => h.logs.push(l), summary: (l) => h.summaries.push(l) },
	};
	return h;
}

const SECRETS = { STACK_BOT_APP_ID: '1', STACK_BOT_PRIVATE_KEY: 'pem' };

test('discover: репозитории всех установок, ref — default-ветка, токен — своей установки', async () => {
	const h = harness();
	const found = await discover(h.github, 'jwt');
	expect(found.consumers).toStrictEqual([
		{ repo: 'acme/app', ref: 'main', token: 'token-1' },
		{ repo: 'other-org/app', ref: 'dev', token: 'token-2' },
	]);
	expect(found.installations).toBe(2);
	expect(found.failed).toBe(0);
	expect(h.calls).toContain('isSyncActive:other-org/app:token-2');
});

test('discover: архивный и выключенный репозиторий пропущены, их workflow не запрашивается', async () => {
	const h = harness([
		{
			id: 1,
			repos: [
				{ fullName: 'acme/old', archived: true },
				{ fullName: 'acme/off', disabled: true },
				{ fullName: 'acme/app' },
			],
		},
	]);
	const found = await discover(h.github, 'jwt');
	expect(found.consumers.map((c) => c.repo)).toStrictEqual(['acme/app']);
	expect(h.calls.filter((c) => c.startsWith('isSyncActive'))).toStrictEqual([
		'isSyncActive:acme/app:token-1',
	]);
});

test('discover: репозиторий без активного workflow — не потребитель и не сбой', async () => {
	const h = harness([{ id: 1, repos: [{ fullName: 'acme/app', active: false }] }]);
	const found = await discover(h.github, 'jwt');
	expect(found.consumers).toStrictEqual([]);
	expect(found.failed).toBe(0);
});

test('discover: приостановленная установка пропущена — токен не запрашивается, в installations её нет', async () => {
	const h = harness([
		{ id: 1, suspended: true, repos: [{ fullName: 'acme/app' }] },
		{ id: 2, repos: [{ fullName: 'other-org/app', defaultBranch: 'dev' }] },
	]);
	const found = await discover(h.github, 'jwt');
	expect(found.installations).toBe(1);
	expect(found.failed).toBe(0);
	expect(found.consumers.map((c) => c.repo)).toStrictEqual(['other-org/app']);
	expect(h.calls).not.toContain('getInstallationToken:1');
});

test('discover: сбой токена одной установки — failed 1, остальные обойдены', async () => {
	const h = harness(WORLD, {
		getInstallationToken: async (id) => {
			if (id === 1) throw new Error('token failed for acme/app');
			return `token-${id}`;
		},
	});
	const found = await discover(h.github, 'jwt');
	expect(found.failed).toBe(1);
	expect(found.installations).toBe(2);
	expect(found.consumers.map((c) => c.repo)).toStrictEqual(['other-org/app']);
});

test('discover: сбой списка репозиториев одной установки — failed 1, остальные обойдены', async () => {
	const h = harness(WORLD);
	const real = h.github.getRepositories;
	h.github.getRepositories = async (token) => {
		if (token === 'token-1') throw new Error('list failed');
		return await real(token);
	};
	const found = await discover(h.github, 'jwt');
	expect(found.failed).toBe(1);
	expect(found.consumers.map((c) => c.repo)).toStrictEqual(['other-org/app']);
});

test('discover: сбой запроса workflow — failed 1, а не «не потребитель»', async () => {
	const h = harness([{ id: 1, repos: [{ fullName: 'acme/broken' }, { fullName: 'acme/app' }] }], {
		isSyncActive: async (repo) => {
			if (repo === 'acme/broken') throw new Error('workflow failed');
			return true;
		},
	});
	const found = await discover(h.github, 'jwt');
	expect(found.failed).toBe(1);
	expect(found.consumers.map((c) => c.repo)).toStrictEqual(['acme/app']);
});

test('discover: ошибка getInstallations пробрасывается', async () => {
	const h = harness(WORLD, {
		getInstallations: async () => {
			throw new Error('installations failed');
		},
	});
	await expect(discover(h.github, 'jwt')).rejects.toThrow('installations failed');
});

test('runRollout: default-ветка dev — dispatch с ref dev', async () => {
	const h = harness();
	await runRollout({ VERSION: 'v1.2.3', ...SECRETS }, h.github, h.out);
	expect(h.dispatched).toStrictEqual([
		{ consumer: { repo: 'acme/app', ref: 'main', token: 'token-1' }, version: '1.2.3' },
		{ consumer: { repo: 'other-org/app', ref: 'dev', token: 'token-2' }, version: '1.2.3' },
	]);
});

test('runRollout: счётчики в log и summary одной строкой', async () => {
	const h = harness();
	const result = await runRollout({ VERSION: '1.2.3', ...SECRETS }, h.github, h.out);
	expect(result).toStrictEqual({ installations: 2, consumers: 2, dispatched: 2, failed: 0 });
	expect(h.logs).toEqual(['installations: 2, consumers: 2, dispatched: 2, failed: 0']);
	expect(h.summaries).toEqual(['installations: 2, consumers: 2, dispatched: 2, failed: 0']);
});

test('runRollout: сбой dispatch одного потребителя не мешает остальным, failed складывается со сбоями обхода', async () => {
	const world: WorldInstallation[] = [
		{ id: 1, repos: [{ fullName: 'acme/app' }, { fullName: 'acme/second' }] },
		{ id: 2, repos: [{ fullName: 'other-org/app' }] },
		{ id: 3, repos: [{ fullName: 'third/app' }] },
	];
	const h = harness(world, {
		getInstallationToken: async (id) => {
			if (id === 3) throw new Error('token failed');
			return `token-${id}`;
		},
	});
	const real = h.github.dispatchSync;
	h.github.dispatchSync = async (consumer, version) => {
		if (consumer.repo === 'acme/second') throw new Error('dispatch failed');
		await real(consumer, version);
	};
	const result = await runRollout({ VERSION: '1.2.3', ...SECRETS }, h.github, h.out);
	expect(result).toStrictEqual({ installations: 3, consumers: 3, dispatched: 2, failed: 2 });
	expect(h.dispatched.map((d) => d.consumer.repo)).toStrictEqual(['acme/app', 'other-org/app']);
});

// Публичный репозиторий: имена репозиториев не должны попасть в вывод, даже когда ошибки обхода и
// вызова несут имя репозитория в сообщении.
test('runRollout: ни имён репозиториев, ни текста ошибок в log и summary', async () => {
	const name = 'acme/secret-internal-name';
	const world: WorldInstallation[] = [
		{ id: 1, repos: [{ fullName: name }] },
		{ id: 2, repos: [{ fullName: 'a/b' }] },
		{ id: 3, repos: [{ fullName: 'c/d' }] },
		{ id: 4, repos: [{ fullName: 'e/f' }, { fullName: 'g/h' }] },
	];
	const h = harness(world, {
		getInstallationToken: async (id) => {
			if (id === 2) throw new Error(`token for ${name}`);
			return `token-${id}`;
		},
		getRepositories: async (token) => {
			if (token === 'token-3') throw new Error(`list for ${name}`);
			return token === 'token-4'
				? [
						{ fullName: 'e/f', defaultBranch: 'main', archived: false, disabled: false },
						{ fullName: 'g/h', defaultBranch: 'main', archived: false, disabled: false },
					]
				: [{ fullName: name, defaultBranch: 'main', archived: false, disabled: false }];
		},
		isSyncActive: async (repo) => {
			if (repo === 'e/f') throw new Error(`workflow for ${name}`);
			return true;
		},
		dispatchSync: async () => {
			throw new Error(`dispatch to ${name} failed`);
		},
	});
	const result = await runRollout({ VERSION: '1.2.3', ...SECRETS }, h.github, h.out);
	expect(result).toStrictEqual({ installations: 4, consumers: 2, dispatched: 0, failed: 5 });
	expect(h.logs).toEqual(['installations: 4, consumers: 2, dispatched: 0, failed: 5']);
	const printed = [...h.logs, ...h.summaries].join('\n');
	expect(printed).not.toContain('secret-internal-name');
	expect(printed).not.toContain('token');
});

test('exitCode: 1 при failed > 0 и при consumers = 0, иначе 0', () => {
	expect(exitCode({ consumers: 2, failed: 0 })).toBe(0);
	expect(exitCode({ consumers: 2, failed: 1 })).toBe(1);
	expect(exitCode({ consumers: 0, failed: 0 })).toBe(1);
});

test('runRollout: нет секретов — ошибка до вызова GitHub', async () => {
	const h = harness();
	await expect(runRollout({ VERSION: '1.2.3' }, h.github, h.out)).rejects.toThrow(
		'STACK_BOT_APP_ID/STACK_BOT_PRIVATE_KEY are not set',
	);
	expect(h.calls).toEqual([]);
});

test('runRollout: VERSION с префиксом v доходит до dispatch без него', async () => {
	const h = harness([{ id: 1, repos: [{ fullName: 'acme/app' }] }]);
	await runRollout({ VERSION: 'v1.2.3', ...SECRETS }, h.github, h.out);
	expect(h.dispatched.map((d) => d.version)).toEqual(['1.2.3']);
	expect(h.calls).toEqual([
		'signAppJwt',
		'getInstallations',
		'getInstallationToken:1',
		'getRepositories:token-1',
		'isSyncActive:acme/app:token-1',
		'dispatchSync:acme/app',
	]);
});

test('consoleOutput: summary дописывает строку в файл GITHUB_STEP_SUMMARY', () => {
	const dir = mkdtempSync(join(tmpdir(), 'rollout-'));
	try {
		const path = join(dir, 'summary.md');
		consoleOutput(path).summary('x');
		expect(readFileSync(path, 'utf8')).toBe('x\n');
		consoleOutput(path).summary('y');
		expect(readFileSync(path, 'utf8')).toBe('x\ny\n');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('runRollout: JWT подписывается ключами из env и доходит до обмена токена', async () => {
	const h = harness([{ id: 1, repos: [] }]);
	await runRollout(
		{ VERSION: '1.2.3', STACK_BOT_APP_ID: '77', STACK_BOT_PRIVATE_KEY: 'pem-x' },
		h.github,
		h.out,
	);
	expect(h.args).toEqual(['sign:77:pem-x', 'token:1:jwt']);
});

test('runRollout: не хватает одного из секретов — ошибка до вызова GitHub', async () => {
	for (const env of [{ STACK_BOT_APP_ID: '1' }, { STACK_BOT_PRIVATE_KEY: 'pem' }]) {
		const h = harness();
		await expect(runRollout({ VERSION: '1.2.3', ...env }, h.github, h.out)).rejects.toThrow(
			'are not set',
		);
		expect(h.calls).toEqual([]);
	}
});

test('runRollout: VERSION не задан — ошибка о теге, а не TypeError, до вызова GitHub', async () => {
	const h = harness();
	await expect(runRollout({ ...SECRETS }, h.github, h.out)).rejects.toThrow('not a version tag');
	expect(h.calls).toEqual([]);
});

interface Seen {
	url: string;
	init: RequestInit | undefined;
}

// Подмена `fetch`: ответы по очереди, запросы в журнал.
async function withFetch(
	respond: (url: string, n: number) => Response,
	run: () => Promise<void>,
): Promise<Seen[]> {
	const seen: Seen[] = [];
	const original = globalThis.fetch;
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		seen.push({ url: String(input), init });
		return respond(String(input), seen.length);
	}) as typeof fetch;
	try {
		await run();
	} finally {
		globalThis.fetch = original;
	}
	return seen;
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), { status: 200, headers });

test('getRepositories: читает страницы, пока link несёт rel="next"', async () => {
	let repos: Awaited<ReturnType<typeof getRepositories>> = [];
	const page = (name: string, branch: string) => ({
		total_count: 2,
		repositories: [{ full_name: name, default_branch: branch, archived: false, disabled: true }],
	});
	const seen = await withFetch(
		(url) =>
			url.endsWith('page=1')
				? json(page('acme/app', 'main'), {
						link: '<https://api.github.com/installation/repositories?per_page=100&page=2>; rel="next"',
					})
				: json(page('other-org/app', 'dev')),
		async () => {
			repos = await getRepositories('t');
		},
	);
	expect(seen.map((s) => s.url)).toStrictEqual([
		'https://api.github.com/installation/repositories?per_page=100&page=1',
		'https://api.github.com/installation/repositories?per_page=100&page=2',
	]);
	expect(repos).toStrictEqual([
		{ fullName: 'acme/app', defaultBranch: 'main', archived: false, disabled: true },
		{ fullName: 'other-org/app', defaultBranch: 'dev', archived: false, disabled: true },
	]);
});

test('getInstallations: читает страницы, suspended_at → suspended', async () => {
	let found: Awaited<ReturnType<typeof getInstallations>> = [];
	const seen = await withFetch(
		(url) =>
			url.endsWith('page=1')
				? json([{ id: 1, suspended_at: null }], { link: '<x?page=2>; rel="next"' })
				: json([{ id: 2, suspended_at: '2026-01-01T00:00:00Z' }], {
						link: '<x?page=1>; rel="prev"',
					}),
		async () => {
			found = await getInstallations('jwt');
		},
	);
	expect(seen.map((s) => s.url)).toStrictEqual([
		'https://api.github.com/app/installations?per_page=100&page=1',
		'https://api.github.com/app/installations?per_page=100&page=2',
	]);
	expect(found).toStrictEqual([
		{ id: 1, suspended: false },
		{ id: 2, suspended: true },
	]);
});

// Срок запроса: `AbortSignal.timeout` подменён на уже сработавший сигнал и записывает срок, так
// что тест не ждёт 30 секунд; подмена `fetch` отвечает отказом, когда сигнал сработал.
test('запрос к GitHub несёт срок 30 секунд: зависший ответ — исключение, а не ожидание', async () => {
	const originalTimeout = AbortSignal.timeout;
	const deadlines: number[] = [];
	AbortSignal.timeout = ((ms: number) => {
		deadlines.push(ms);
		return AbortSignal.abort();
	}) as typeof AbortSignal.timeout;
	let error: unknown;
	try {
		await withFetchHanging(async () => {
			try {
				await isSyncActive('acme/app', 't');
			} catch (e) {
				error = e;
			}
		});
	} finally {
		AbortSignal.timeout = originalTimeout;
	}
	expect(deadlines).toStrictEqual([30_000]);
	expect(error).toBeInstanceOf(Error);
});

async function withFetchHanging(run: () => Promise<void>): Promise<void> {
	const original = globalThis.fetch;
	globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) =>
		new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
			if (init?.signal?.aborted) reject(new Error('aborted'));
		})) as typeof fetch;
	try {
		await run();
	} finally {
		globalThis.fetch = original;
	}
}

test('isSyncActive: active — true; disabled_manually и 404 — false; 403 и 500 — исключение', async () => {
	const ask = async (status: number, body?: unknown) => {
		let answer: boolean | undefined;
		let error: unknown;
		const seen = await withFetch(
			() => new Response(body === undefined ? null : JSON.stringify(body), { status }),
			async () => {
				try {
					answer = await isSyncActive('acme/app', 't');
				} catch (e) {
					error = e;
				}
			},
		);
		return { answer, error, url: seen[0]?.url };
	};
	const active = await ask(200, { state: 'active' });
	expect(active.answer).toBe(true);
	expect(active.url).toBe(
		`https://api.github.com/repos/acme/app/actions/workflows/${DISPATCH_WORKFLOW}`,
	);
	expect((await ask(200, { state: 'disabled_manually' })).answer).toBe(false);
	expect((await ask(404)).answer).toBe(false);
	expect(String((await ask(403)).error)).toContain('403');
	expect(String((await ask(500)).error)).toContain('500');
});

test('dispatchSync: POST в workflow DISPATCH_WORKFLOW с ref потребителя и токеном его установки', async () => {
	const seen = await withFetch(
		() => new Response(null, { status: 204 }),
		async () => {
			await dispatchSync({ repo: 'acme/app', ref: 'dev', token: 't' }, '1.2.3');
		},
	);
	expect(seen).toHaveLength(1);
	expect(seen[0]?.url).toBe(
		`https://api.github.com/repos/acme/app/actions/workflows/${DISPATCH_WORKFLOW}/dispatches`,
	);
	expect(seen[0]?.init?.method).toBe('POST');
	expect(JSON.parse(String(seen[0]?.init?.body))).toStrictEqual({
		ref: 'dev',
		inputs: { version: '1.2.3' },
	});
	expect(dispatchRequest('1.2.3', 'dev')).toStrictEqual({
		ref: 'dev',
		inputs: { version: '1.2.3' },
	});
	expect(new Headers(seen[0]?.init?.headers).get('authorization')).toBe('Bearer t');
});

test('getInstallationToken: POST обмена токена установки', async () => {
	let token = '';
	const seen = await withFetch(
		() => json({ token: 'abc' }),
		async () => {
			token = await getInstallationToken(7, 'jwt');
		},
	);
	expect(token).toBe('abc');
	expect(seen[0]?.url).toBe('https://api.github.com/app/installations/7/access_tokens');
	expect(seen[0]?.init?.method).toBe('POST');
});

test('githubApi: прод-adapter — те самые шесть функций', () => {
	expect(githubApi.signAppJwt).toBe(signAppJwt);
	expect(githubApi.getInstallations).toBe(getInstallations);
	expect(githubApi.getInstallationToken).toBe(getInstallationToken);
	expect(githubApi.getRepositories).toBe(getRepositories);
	expect(githubApi.isSyncActive).toBe(isSyncActive);
	expect(githubApi.dispatchSync).toBe(dispatchSync);
});

test('consoleOutput: log печатает строку в console.log', () => {
	const lines: string[] = [];
	const original = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		consoleOutput(undefined).log('hello');
	} finally {
		console.log = original;
	}
	expect(lines).toEqual(['hello']);
});

test('consoleOutput: без пути summary ничего не пишет и не падает', () => {
	expect(() => consoleOutput(undefined).summary('x')).not.toThrow();
});

test('signAppJwt: валидная RS256-подпись, iss/iat/exp выставлены', () => {
	const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
	const privatePem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
	const now = 1_700_000_000;
	const jwt = signAppJwt('12345', privatePem, now);
	const [headerB64, payloadB64, sigB64] = jwt.split('.');
	expect(headerB64).toBeDefined();
	expect(payloadB64).toBeDefined();
	expect(sigB64).toBeDefined();
	const header = JSON.parse(Buffer.from(headerB64 as string, 'base64url').toString()) as {
		alg: string;
	};
	const payload = JSON.parse(Buffer.from(payloadB64 as string, 'base64url').toString()) as {
		iss: string;
		iat: number;
		exp: number;
	};
	expect(header.alg).toBe('RS256');
	expect(payload.iss).toBe('12345');
	expect(payload.iat).toBe(now - 60);
	expect(payload.exp).toBe(now + 600);
	const verifier = createVerify('RSA-SHA256').update(`${headerB64}.${payloadB64}`);
	expect(verifier.verify(publicKey, Buffer.from(sigB64 as string, 'base64url'))).toBe(true);
});

// Строка `import.meta.main` исполняется только при запуске файла как скрипта — гоняем его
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
	if (url.endsWith('/actions/workflows/stack-sync.yml')) return json({ state: 'active' });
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
		const script = fileURLToPath(new URL('./rollout.ts', import.meta.url));
		const res = Bun.spawnSync([process.execPath, '--preload', preload, script, ...args], {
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

test('rollout.ts как скрипт: боевая сборка — счётчики в stdout и summary, код 0', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'ok' });
	const line = 'installations: 1, consumers: 1, dispatched: 1, failed: 0';
	expect(res.stdout).toContain(line);
	expect(res.summary).toContain(line);
	expect(res.exitCode).toBe(0);
});

test('rollout.ts как скрипт: dispatch отвечает 422 — код 1, счётчики напечатаны, имени репозитория нет ни в stdout, ни в stderr', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'dispatch422' });
	expect(res.stdout).toContain('installations: 1, consumers: 1, dispatched: 0, failed: 1');
	expect(res.exitCode).toBe(1);
	expect(res.stdout + res.stderr).not.toContain('secret-internal-name');
});

test('rollout.ts как скрипт: потребителей нет — consumers: 0 и код 1', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'none' });
	expect(res.stdout).toContain('installations: 1, consumers: 0, dispatched: 0, failed: 0');
	expect(res.exitCode).toBe(1);
});

test('rollout.ts как скрипт: нет секретов — ненулевой код выхода', () => {
	const res = runScript({ VERSION: 'v1.2.3', FAKE_MODE: 'ok' });
	expect(res.stderr).toContain('are not set');
	expect(res.exitCode).not.toBe(0);
});

test('listConsumers: имена по алфавиту и счётчики в log, dispatch и summary не вызваны, VERSION не нужна', async () => {
	const h = harness([
		{ id: 2, repos: [{ fullName: 'other-org/app' }] },
		{ id: 1, repos: [{ fullName: 'acme/app' }] },
	]);
	const discovery = await listConsumers(SECRETS, h.github, h.out);
	expect(h.logs).toEqual([
		'acme/app',
		'other-org/app',
		'installations: 2, consumers: 2, failed: 0',
	]);
	expect(h.summaries).toEqual([]);
	expect(h.calls.some((c) => c.startsWith('dispatchSync'))).toBe(false);
	expect(discovery.consumers.map((c) => c.repo).toSorted()).toEqual(['acme/app', 'other-org/app']);
});

test('listConsumers: токен установки не попадает в log', async () => {
	const h = harness();
	await listConsumers(SECRETS, h.github, h.out);
	expect(h.logs.join('\n')).not.toContain('token-');
});

test('listConsumers: GITHUB_ACTIONS в окружении — отказ до вызова GitHub, ничего не напечатано', async () => {
	for (const value of ['true', '']) {
		const h = harness();
		await expect(
			listConsumers({ ...SECRETS, GITHUB_ACTIONS: value }, h.github, h.out),
		).rejects.toThrow('--list prints repository names and does not run in CI');
		expect(h.calls).toEqual([]);
		expect(h.logs).toEqual([]);
	}
});

test('listConsumers: нет одного из секретов — ошибка до вызова GitHub', async () => {
	for (const env of [{ STACK_BOT_APP_ID: '1' }, { STACK_BOT_PRIVATE_KEY: 'pem' }, {}]) {
		const h = harness();
		await expect(listConsumers(env, h.github, h.out)).rejects.toThrow(
			'STACK_BOT_APP_ID/STACK_BOT_PRIVATE_KEY are not set',
		);
		expect(h.calls).toEqual([]);
	}
});

test('run: --list — список, без аргументов — рассылка', async () => {
	const list = harness();
	expect(await run(['--list'], SECRETS, list.github, list.out)).toBe(0);
	expect(list.logs).toEqual([
		'acme/app',
		'other-org/app',
		'installations: 2, consumers: 2, failed: 0',
	]);
	expect(list.dispatched).toEqual([]);

	const rollout = harness();
	expect(await run([], { VERSION: '1.2.3', ...SECRETS }, rollout.github, rollout.out)).toBe(0);
	expect(rollout.dispatched.map((d) => d.consumer.repo)).toEqual(['acme/app', 'other-org/app']);
	expect(rollout.logs).toEqual(['installations: 2, consumers: 2, dispatched: 2, failed: 0']);
});

test('run: неизвестный аргумент, в том числе --lst и --list с лишним словом, — ошибка до вызова GitHub', async () => {
	for (const argv of [['--lst'], ['--list', 'extra'], ['list'], ['--list', '--list']]) {
		const h = harness();
		await expect(run(argv, { VERSION: '1.2.3', ...SECRETS }, h.github, h.out)).rejects.toThrow(
			`unknown arguments: ${argv.join(' ')}`,
		);
		expect(h.calls).toEqual([]);
		expect(h.logs).toEqual([]);
	}
});

test('run: код 1, когда --list нашёл сбой обхода или ни одного потребителя', async () => {
	const failing = harness(WORLD, {
		getInstallationToken: async (id) => {
			if (id === 2) throw new Error('boom');
			return `token-${id}`;
		},
	});
	expect(await run(['--list'], SECRETS, failing.github, failing.out)).toBe(1);
	expect(failing.logs).toEqual(['acme/app', 'installations: 2, consumers: 1, failed: 1']);

	const empty = harness([]);
	expect(await run(['--list'], SECRETS, empty.github, empty.out)).toBe(1);
	expect(empty.logs).toEqual(['installations: 0, consumers: 0, failed: 0']);
});

test('rollout.ts как скрипт: --list печатает имена, /dispatches не запрошен, код 0', () => {
	// Фейк отвечает на /dispatches 500: вызов покрасил бы код выхода.
	const res = runScript({ ...keys(), FAKE_MODE: 'dispatch500' }, ['--list']);
	expect(res.stdout).toBe('acme/secret-internal-name\ninstallations: 1, consumers: 1, failed: 0\n');
	expect(res.exitCode).toBe(0);
});

test('rollout.ts как скрипт: --list при GITHUB_ACTIONS=true — ненулевой код, имени нет ни в stdout, ни в stderr', () => {
	const res = runScript({ ...keys(), FAKE_MODE: 'ok', GITHUB_ACTIONS: 'true' }, ['--list']);
	expect(res.exitCode).not.toBe(0);
	expect(res.stderr).toContain('does not run in CI');
	expect(res.stdout + res.stderr).not.toContain('secret-internal-name');
});

const FIVE: WorldInstallation[] = [
	{
		id: 1,
		repos: ['a', 'b', 'c', 'd', 'e'].map((n) => ({ fullName: `acme/${n}` })),
	},
];

// Пауза пишется в тот же журнал вызовов, что и dispatch: видно, между какими вызовами она стоит.
function recordingWait(h: Harness): (ms: number) => Promise<void> {
	return async (ms) => {
		h.calls.push(`wait:${ms}`);
	};
}

test('readWavePlan: пусто и не задано — значения по умолчанию', () => {
	expect(readWavePlan({})).toStrictEqual({ size: 4, pauseMinutes: 15 });
	expect(readWavePlan({ ROLLOUT_WAVE_SIZE: '', ROLLOUT_WAVE_PAUSE_MINUTES: '' })).toStrictEqual({
		size: 4,
		pauseMinutes: 15,
	});
	expect(readWavePlan({ ROLLOUT_WAVE_SIZE: '6', ROLLOUT_WAVE_PAUSE_MINUTES: '0' })).toStrictEqual({
		size: 6,
		pauseMinutes: 0,
	});
});

test('readWavePlan: не целое, со знаком, с пробелами и размер 0 — ошибка с именем переменной', () => {
	for (const bad of ['abc', '-1', ' 4', '4.5', '0', '1e1']) {
		expect(() => readWavePlan({ ROLLOUT_WAVE_SIZE: bad })).toThrow(
			`ROLLOUT_WAVE_SIZE must be an integer >= 1, got '${bad}'`,
		);
	}
	expect(() => readWavePlan({ ROLLOUT_WAVE_PAUSE_MINUTES: '-5' })).toThrow(
		"ROLLOUT_WAVE_PAUSE_MINUTES must be an integer >= 0, got '-5'",
	);
});

test('splitWaves: порядок сохраняется, последняя волна — остаток', () => {
	expect(splitWaves([1, 2, 3, 4, 5], 2)).toStrictEqual([[1, 2], [3, 4], [5]]);
	expect(splitWaves([1, 2], 4)).toStrictEqual([[1, 2]]);
	expect(splitWaves([], 4)).toStrictEqual([]);
});

test('runRollout: волны по размеру, пауза в мс только между волнами, строки волн без имён', async () => {
	const h = harness(FIVE);
	const env = {
		VERSION: '1.2.3',
		ROLLOUT_WAVE_SIZE: '2',
		ROLLOUT_WAVE_PAUSE_MINUTES: '3',
		...SECRETS,
	};
	const result = await runRollout(env, h.github, h.out, recordingWait(h));
	expect(h.calls.filter((c) => c.startsWith('dispatchSync') || c.startsWith('wait'))).toStrictEqual(
		[
			'dispatchSync:acme/a',
			'dispatchSync:acme/b',
			'wait:180000',
			'dispatchSync:acme/c',
			'dispatchSync:acme/d',
			'wait:180000',
			'dispatchSync:acme/e',
		],
	);
	expect(result).toStrictEqual({ installations: 1, consumers: 5, dispatched: 5, failed: 0 });
	expect(h.logs).toStrictEqual([
		'wave 1/3: dispatched 2, failed 0',
		'pause 3 min before wave 2/3',
		'wave 2/3: dispatched 2, failed 0',
		'pause 3 min before wave 3/3',
		'wave 3/3: dispatched 1, failed 0',
		'installations: 1, consumers: 5, dispatched: 5, failed: 0',
	]);
	expect(h.summaries).toStrictEqual(['installations: 1, consumers: 5, dispatched: 5, failed: 0']);
});

test('runRollout: сбой в волне считается в её строке и в итоге, следующая волна идёт', async () => {
	const h = harness(FIVE);
	const real = h.github.dispatchSync;
	h.github.dispatchSync = async (consumer, version) => {
		if (consumer.repo === 'acme/b') throw new Error('dispatch failed for acme/b');
		await real(consumer, version);
	};
	const env = {
		VERSION: '1.2.3',
		ROLLOUT_WAVE_SIZE: '2',
		ROLLOUT_WAVE_PAUSE_MINUTES: '1',
		...SECRETS,
	};
	const result = await runRollout(env, h.github, h.out, recordingWait(h));
	expect(result).toStrictEqual({ installations: 1, consumers: 5, dispatched: 4, failed: 1 });
	expect(h.logs[0]).toBe('wave 1/3: dispatched 1, failed 1');
	expect(h.dispatched.map((d) => d.consumer.repo)).toStrictEqual([
		'acme/a',
		'acme/c',
		'acme/d',
		'acme/e',
	]);
	expect(h.logs.join('\n')).not.toContain('acme');
});

test('runRollout: пауза 0 — волны без ожидания', async () => {
	const h = harness(FIVE);
	const env = {
		VERSION: '1.2.3',
		ROLLOUT_WAVE_SIZE: '2',
		ROLLOUT_WAVE_PAUSE_MINUTES: '0',
		...SECRETS,
	};
	await runRollout(env, h.github, h.out, recordingWait(h));
	expect(h.calls.filter((c) => c.startsWith('wait'))).toStrictEqual([]);
	expect(h.logs.filter((l) => l.startsWith('pause'))).toStrictEqual([]);
	expect(h.dispatched).toHaveLength(5);
});

test('runRollout: по умолчанию до четырёх потребителей — одна волна, ни паузы, ни строк о волнах', async () => {
	const h = harness();
	await runRollout({ VERSION: '1.2.3', ...SECRETS }, h.github, h.out, recordingWait(h));
	expect(h.calls.filter((c) => c.startsWith('wait'))).toStrictEqual([]);
	expect(h.logs).toStrictEqual(['installations: 2, consumers: 2, dispatched: 2, failed: 0']);
});

test('runRollout: неверный размер волны — ошибка до вызова GitHub', async () => {
	const h = harness();
	await expect(
		runRollout(
			{ VERSION: '1.2.3', ROLLOUT_WAVE_SIZE: 'four', ...SECRETS },
			h.github,
			h.out,
			recordingWait(h),
		),
	).rejects.toThrow("ROLLOUT_WAVE_SIZE must be an integer >= 1, got 'four'");
	expect(h.calls).toStrictEqual([]);
});
