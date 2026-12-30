// The GitHub adapter of the rollout: requests, pages, deadlines and the JWT signature; `fetch` is replaced, the network is not touched.
import { createVerify, generateKeyPairSync } from 'node:crypto';

import { expect, test } from 'bun:test';

import {
	dispatchRequest,
	dispatchSync,
	getInstallations,
	getInstallationToken,
	getRepositories,
	githubApi,
	isSyncActive,
	signAppJwt,
} from './rollout.ts';

const WORKFLOW = 'acme-sync.yml';

interface Seen {
	url: string;
	init: RequestInit | undefined;
}

// Replaces `fetch`: answers in turn, requests go to a log.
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

test('getRepositories: reads pages while link carries rel="next"', async () => {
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

test('getInstallations: reads pages, suspended_at → suspended', async () => {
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

// The request deadline: `AbortSignal.timeout` is replaced by an already aborted signal and records the deadline, so
// the test does not wait 30 seconds; the replaced `fetch` rejects when the signal has fired.
test('a request to GitHub carries a 30 second deadline: a hung response is an exception, not a wait', async () => {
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
				await isSyncActive('acme/app', 't', WORKFLOW);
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

test('isSyncActive: active is true; disabled_manually and 404 are false; 403 and 500 are an exception', async () => {
	const ask = async (status: number, body?: unknown) => {
		let answer: boolean | undefined;
		let error: unknown;
		const seen = await withFetch(
			() => new Response(body === undefined ? null : JSON.stringify(body), { status }),
			async () => {
				try {
					answer = await isSyncActive('acme/app', 't', WORKFLOW);
				} catch (e) {
					error = e;
				}
			},
		);
		return { answer, error, url: seen[0]?.url };
	};
	const active = await ask(200, { state: 'active' });
	expect(active.answer).toBe(true);
	expect(active.url).toBe(`https://api.github.com/repos/acme/app/actions/workflows/${WORKFLOW}`);
	expect((await ask(200, { state: 'disabled_manually' })).answer).toBe(false);
	expect((await ask(404)).answer).toBe(false);
	expect(String((await ask(403)).error)).toContain('403');
	expect(String((await ask(500)).error)).toContain('500');
});

test("dispatchSync: a POST to the workflow of the given name with the consumer's ref and its installation token", async () => {
	const seen = await withFetch(
		() => new Response(null, { status: 204 }),
		async () => {
			await dispatchSync(
				{ repo: 'acme/app', ref: 'dev', installation: 7, token: 't' },
				'1.2.3',
				WORKFLOW,
			);
		},
	);
	expect(seen).toHaveLength(1);
	expect(seen[0]?.url).toBe(
		`https://api.github.com/repos/acme/app/actions/workflows/${WORKFLOW}/dispatches`,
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

test('getInstallationToken: the POST that exchanges for the installation token', async () => {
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

test('githubApi: the production adapter has the very same six functions', () => {
	expect(githubApi.signAppJwt).toBe(signAppJwt);
	expect(githubApi.getInstallations).toBe(getInstallations);
	expect(githubApi.getInstallationToken).toBe(getInstallationToken);
	expect(githubApi.getRepositories).toBe(getRepositories);
	expect(githubApi.isSyncActive).toBe(isSyncActive);
	expect(githubApi.dispatchSync).toBe(dispatchSync);
});

test('signAppJwt: a valid RS256 signature, iss/iat/exp are set', () => {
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
