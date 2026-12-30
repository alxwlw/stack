import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { npmRegistryReader, type Registry, waitVisible } from './registry.ts';
import { ROOT, testEnv } from './testkit.ts';
import { ACME_ROOT } from './testkit-acme.ts';

const npmjs = () => ({ url: 'https://registry.npmjs.org' });

/**
 * A fake registry: `served` reads the set of name and version pairs, `visibleAfter` is how many polls an entry is "not visible".
 * waitVisible must not call `has`: it writes to the log, and the exact list of the log catches that.
 */
function fakeRegistry(opts: { present?: string[]; visibleAfter?: Record<string, number> } = {}) {
	const present = new Set(opts.present ?? []);
	const calls: string[] = [];
	const polls = new Map<string, number>();
	const registry: Registry = {
		has(name, version) {
			calls.push(`has ${name}@${version}`);
			return Promise.resolve(true);
		},
		served(name, version) {
			calls.push(`served ${name}@${version}`);
			const n = (polls.get(name) ?? 0) + 1;
			polls.set(name, n);
			const after = opts.visibleAfter?.[name];
			return Promise.resolve(
				present.has(`${name}@${version}`) || (after !== undefined && n >= after)
					? 'served'
					: 'unlisted',
			);
		},
	};
	return { registry, calls };
}

const wanted = (...names: string[]) => names.map((name) => ({ name, version: '1.0.0' }));

describe('waitVisible', () => {
	const noSleep = (): Promise<void> => Promise.resolve();

	test('an empty list resolves without a poll or a sleep', async () => {
		const calls: string[] = [];
		const registry: Registry = {
			has: () => Promise.resolve(false),
			served: async (n, v) => (calls.push(`${n}@${v}`), 'served'),
		};
		let slept = 0;
		await waitVisible([], registry, {
			attempts: 3,
			intervalMs: 1,
			sleep: async () => {
				slept++;
			},
		});
		expect(calls).toEqual([]);
		expect(slept).toBe(0);
	});

	test('every entry is polled with its own version', async () => {
		const calls: string[] = [];
		const registry: Registry = {
			has: () => Promise.resolve(false),
			served: async (n, v) => (calls.push(`${n}@${v}`), 'served'),
		};
		await waitVisible(
			[
				{ name: '@acme/a', version: '1.0.0' },
				{ name: '@acme/b', version: '2.0.0' },
			],
			registry,
			{ attempts: 1, intervalMs: 0 },
		);
		expect(calls).toEqual(['@acme/a@1.0.0', '@acme/b@2.0.0']);
	});

	test('when the attempts run out the error names name@version of every invisible entry, with a sleep between attempts', async () => {
		let slept = 0;
		const registry: Registry = {
			has: () => Promise.resolve(false),
			served: async (n) => (n === '@acme/a' ? 'served' : 'unlisted'),
		};
		await expect(
			waitVisible(
				[
					{ name: '@acme/a', version: '1.0.0' },
					{ name: '@acme/b', version: '2.0.0' },
					{ name: '@acme/c', version: '2.0.0' },
				],
				registry,
				{
					attempts: 3,
					intervalMs: 5,
					sleep: async () => {
						slept++;
					},
				},
			),
		).rejects.toThrow(
			'not in the registry after 3 attempts: @acme/b@2.0.0 (not in the packument), @acme/c@2.0.0 (not in the packument)',
		);
		expect(slept).toBe(2);
	});

	test('everything visible on the first attempt is one poll per entry', async () => {
		const { registry, calls } = fakeRegistry({ present: ['@x/a@1.0.0', '@x/b@1.0.0'] });
		await waitVisible(wanted('@x/a', '@x/b'), registry, {
			attempts: 5,
			intervalMs: 1,
			sleep: noSleep,
		});
		expect(calls).toEqual(['served @x/a@1.0.0', 'served @x/b@1.0.0']);
	});

	test('a package that appears on the third attempt does not make the visible ones polled again', async () => {
		const { registry, calls } = fakeRegistry({
			present: ['@x/a@1.0.0'],
			visibleAfter: { '@x/b': 3 },
		});
		const sleeps: number[] = [];
		await waitVisible(wanted('@x/a', '@x/b'), registry, {
			attempts: 5,
			intervalMs: 7,
			sleep: (ms) => {
				sleeps.push(ms);
				return Promise.resolve();
			},
		});
		expect(calls).toEqual([
			'served @x/a@1.0.0',
			'served @x/b@1.0.0',
			'served @x/b@1.0.0',
			'served @x/b@1.0.0',
		]);
		expect(sleeps).toEqual([7, 7]);
	});

	test('without an injected sleep: a version visible on the 2nd poll resolves', async () => {
		const { registry, calls } = fakeRegistry({ visibleAfter: { '@x/a': 2 } });
		await waitVisible(wanted('@x/a'), registry, { attempts: 3, intervalMs: 1 });
		expect(calls).toEqual(['served @x/a@1.0.0', 'served @x/a@1.0.0']);
	});
});

describe('waitVisible: registry failures', () => {
	const noSleep = (): Promise<void> => Promise.resolve();

	test("served throws on the first attempt and returns 'served' on the second: the wait finishes", async () => {
		let n = 0;
		const registry: Registry = {
			has: () => Promise.resolve(false),
			served: () => (++n === 1 ? Promise.reject(new Error('500')) : Promise.resolve('served')),
		};
		await waitVisible(wanted('@x/a'), registry, { attempts: 3, intervalMs: 1, sleep: noSleep });
		expect(n).toBe(2);
	});

	test('served always throws: after the attempts the error lists the entry', async () => {
		let n = 0;
		const registry: Registry = {
			has: () => Promise.resolve(false),
			served: () => {
				n++;
				return Promise.reject(new Error('500'));
			},
		};
		await expect(
			waitVisible(wanted('@x/a'), registry, { attempts: 3, intervalMs: 1, sleep: noSleep }),
		).rejects.toThrow('not in the registry after 3 attempts: @x/a@1.0.0 (500)');
		expect(n).toBe(3);
	});
});

describe('waitVisible: the reason of the failure', () => {
	test('the reason is that of the last attempt', async () => {
		let n = 0;
		const registry: Registry = {
			has: () => Promise.resolve(false),
			served: async () => (++n === 1 ? 'unlisted' : 'no-tarball'),
		};
		await expect(
			waitVisible(wanted('@x/a'), registry, {
				attempts: 2,
				intervalMs: 1,
				sleep: () => Promise.resolve(),
			}),
		).rejects.toThrow(
			'not in the registry after 2 attempts: @x/a@1.0.0 (in the packument, but the tarball is not served)',
		);
	});

	test('a tarball 404 until the last attempt is not "ready"', async () => {
		let n = 0;
		const registry: Registry = {
			has: () => Promise.resolve(false),
			served: async () => (n++, 'no-tarball'),
		};
		await expect(
			waitVisible(wanted('@x/a'), registry, {
				attempts: 2,
				intervalMs: 1,
				sleep: () => Promise.resolve(),
			}),
		).rejects.toThrow('not in the registry after');
		expect(n).toBe(2);
	});
});

describe('npmRegistryReader.has', () => {
	const realFetch = globalThis.fetch;
	afterEach(() => {
		globalThis.fetch = realFetch;
	});
	const stub = (res: Response | Error): { urls: string[]; accepts: string[] } => {
		const seen = { urls: [] as string[], accepts: [] as string[] };
		globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
			seen.urls.push(String(input));
			seen.accepts.push(new Headers(init?.headers).get('Accept') ?? '');
			return res instanceof Error ? Promise.reject(res) : Promise.resolve(res);
		}) as typeof fetch;
		return seen;
	};
	const reg = npmRegistryReader(npmjs);

	test('200 with the version is true, 200 without it is false, 404 is false, 500 throws', async () => {
		const doc = JSON.stringify({ versions: { '1.2.3': {} } });
		const seen = stub(new Response(doc, { status: 200 }));
		expect(await reg.has('@test/stack', '1.2.3')).toBe(true);
		expect(seen.urls).toEqual(['https://registry.npmjs.org/@test%2fstack']);
		expect(seen.accepts).toEqual([
			'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*',
		]);
		stub(new Response(doc, { status: 200 }));
		expect(await reg.has('@test/stack', '9.9.9')).toBe(false);
		stub(new Response('{}', { status: 404 }));
		expect(await reg.has('@test/stack', '1.2.3')).toBe(false);
		stub(new Response('boom', { status: 500 }));
		await expect(reg.has('@test/stack', '1.2.3')).rejects.toThrow(
			'@test/stack: the registry answered 500',
		);
	});

	test('a hung request is cut off by the timeout and throws with the package name', async () => {
		// The fake fetch never answers, but respects the signal, as the real one does. A safety net: without
		// a signal it rejects by itself after 2 s, and the test fails on content instead of hanging.
		globalThis.fetch = ((_: unknown, init?: RequestInit) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
				setTimeout(() => reject(new Error('the signal did not fire')), 2000);
			})) as typeof fetch;
		const e = await npmRegistryReader(npmjs, 20)
			.has('@test/stack', '1.2.3')
			.then(
				() => undefined,
				(x: unknown) => x,
			);
		expect(String(e)).toContain('aborted');
		expect(String(e)).toContain('@test/stack');
	});

	test('200 with non-JSON throws with the package name, not a bare JSON Parse error', async () => {
		stub(new Response('<html>', { status: 200 }));
		await expect(reg.has('@test/stack', '1.2.3')).rejects.toThrow(
			/^@test\/stack: unreadable answer of the registry: JSON/,
		);
	});

	test('200 with a body that is not an object (null, [], 7, "x"): has and served throw with the package name, no HEAD is sent', async () => {
		for (const body of ['null', '[]', '7', '"x"']) {
			const msg = '@test/stack: unreadable answer of the registry: not an object';
			stub(new Response(body, { status: 200 }));
			await expect(reg.has('@test/stack', '1.2.3')).rejects.toThrow(msg);
			const log: string[] = [];
			globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
				log.push(`${init?.method ?? 'GET'} ${String(input)}`);
				return Promise.resolve(new Response(body, { status: 200 }));
			}) as typeof fetch;
			await expect(reg.served('@test/stack', '1.2.3')).rejects.toThrow(msg);
			expect(log).toStrictEqual(['GET https://registry.npmjs.org/@test%2fstack']);
		}
	});

	test('a network failure throws with the package name', async () => {
		stub(new Error('ECONNRESET'));
		await expect(reg.has('@test/stack', '1.2.3')).rejects.toThrow(
			'@test/stack: the registry is unreachable: ECONNRESET',
		);
	});
});

describe('npmRegistryReader.served', () => {
	const realFetch = globalThis.fetch;
	afterEach(() => {
		globalThis.fetch = realFetch;
	});
	const PACKUMENT_URL = 'https://registry.npmjs.org/@test%2fstack';
	const tarballUrl = 'https://registry.npmjs.org/@test/stack/-/stack-1.2.3.tgz';
	const withTarball = JSON.stringify({ versions: { '1.2.3': { dist: { tarball: tarballUrl } } } });
	/** `fetch` tells requests apart by URL: the packument is JSON, the tarball is the given answer; the log is `METHOD url`. */
	const stub = (opts: { packument?: Response; tarball?: Response | Error }): string[] => {
		const log: string[] = [];
		globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			// The "+headers" mark on HEAD: the probe must carry no headers of its own (cache headers defeat the measurement).
			log.push(
				`${init?.method ?? 'GET'} ${url}${init?.method === 'HEAD' && init.headers ? ' +headers' : ''}`,
			);
			if (url === PACKUMENT_URL) {
				return Promise.resolve(opts.packument ?? new Response(withTarball, { status: 200 }));
			}
			if (url === tarballUrl) {
				const t = opts.tarball ?? new Response(null, { status: 200 });
				return t instanceof Error ? Promise.reject(t) : Promise.resolve(t);
			}
			return Promise.reject(new Error(`unexpected request ${url}`));
		}) as typeof fetch;
		return log;
	};
	const reg = npmRegistryReader(npmjs);

	test("the version is in the packument and the tarball gives 200: 'served'; HEAD goes exactly to dist.tarball", async () => {
		const log = stub({ tarball: new Response(null, { status: 200 }) });
		expect(await reg.served('@test/stack', '1.2.3')).toBe('served');
		expect(log).toStrictEqual([`GET ${PACKUMENT_URL}`, `HEAD ${tarballUrl}`]);
	});

	test("tarball 404 — 'no-tarball'", async () => {
		stub({ tarball: new Response(null, { status: 404 }) });
		expect(await reg.served('@test/stack', '1.2.3')).toBe('no-tarball');
	});

	test("the version is not in the packument: 'unlisted', no HEAD is sent", async () => {
		const log = stub({});
		expect(await reg.served('@test/stack', '9.9.9')).toBe('unlisted');
		expect(log).toStrictEqual([`GET ${PACKUMENT_URL}`]);
	});

	test("a packument 404 is 'unlisted', no HEAD is sent", async () => {
		const log = stub({ packument: new Response('{}', { status: 404 }) });
		expect(await reg.served('@test/stack', '1.2.3')).toBe('unlisted');
		expect(log).toStrictEqual([`GET ${PACKUMENT_URL}`]);
	});

	test("the version has no dist.tarball or it is not a string: 'unlisted', no HEAD is sent", async () => {
		for (const body of [
			'{"versions":{"1.2.3":{}}}',
			'{"versions":{"1.2.3":{"dist":{"tarball":7}}}}',
		]) {
			const log = stub({ packument: new Response(body, { status: 200 }) });
			expect(await reg.served('@test/stack', '1.2.3')).toBe('unlisted');
			expect(log).toStrictEqual([`GET ${PACKUMENT_URL}`]);
		}
	});

	test('a tarball 500 throws with @test/stack@1.2.3', async () => {
		stub({ tarball: new Response(null, { status: 500 }) });
		await expect(reg.served('@test/stack', '1.2.3')).rejects.toThrow(
			'@test/stack@1.2.3: the tarball URL answered 500',
		);
	});

	test('a network failure on HEAD throws with @test/stack@1.2.3', async () => {
		stub({ tarball: new Error('ECONNRESET') });
		await expect(reg.served('@test/stack', '1.2.3')).rejects.toThrow(
			'@test/stack@1.2.3: the tarball is unreachable: ECONNRESET',
		);
	});

	test('a hung HEAD is cut off by the timeout and throws', async () => {
		// The packument answers at once, HEAD never answers, but respects the signal, as the real fetch does.
		// A safety net: without a signal it rejects by itself after 2 s, and the test fails on content instead of hanging.
		globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
			if (String(input) === PACKUMENT_URL) {
				return Promise.resolve(new Response(withTarball, { status: 200 }));
			}
			return new Promise((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
				setTimeout(() => reject(new Error('the signal did not fire')), 2000);
			});
		}) as typeof fetch;
		const e = await npmRegistryReader(npmjs, 50)
			.served('@test/stack', '1.2.3')
			.then(
				() => undefined,
				(x: unknown) => x,
			);
		expect(String(e)).toContain('@test/stack@1.2.3: the tarball is unreachable: aborted');
	});
});

describe('npmRegistryReader: a private registry', () => {
	const realFetch = globalThis.fetch;
	const servers: ReturnType<typeof Bun.serve>[] = [];
	afterEach(async () => {
		globalThis.fetch = realFetch;
		await Promise.all(servers.splice(0).map((s) => s.stop(true)));
	});

	type Answer = (req: Request) => Response;
	// The paths of the tests themselves. A foreign local process may send `GET /` to a new port: such a request gets
	// 404 and does not go to the log.
	const OWN_PATH = /^[/](?:@acme|t[.]tgz$|blob$)/;
	const listen = (answer: Answer) => {
		const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: answer });
		servers.push(server);
		return `http://127.0.0.1:${server.port}`;
	};
	/**
	 * The registry and a second server. The registry requires `Bearer s` for the packument; the archive lives at `tarball(own, other)`.
	 * `seen` is every request: server, method, path and Authorization.
	 */
	const registries = (
		tarball: (own: string, other: string) => string,
		opts: { own?: Answer; other?: Answer; open?: boolean } = {},
	) => {
		const seen: string[] = [];
		const note = (who: string, req: Request) =>
			seen.push(
				`${who} ${req.method} ${new URL(req.url).pathname} ${req.headers.get('authorization') ?? '-'}`,
			);
		const stray = (req: Request) => !OWN_PATH.test(new URL(req.url).pathname);
		const other = listen((req) => {
			if (stray(req)) return new Response(null, { status: 404 });
			note('other', req);
			return opts.other?.(req) ?? new Response(null);
		});
		const own: string = listen((req) => {
			if (stray(req)) return new Response(null, { status: 404 });
			note('own', req);
			if (new URL(req.url).pathname.startsWith('/@acme%2f')) {
				if (!opts.open && req.headers.get('authorization') !== 'Bearer s') {
					return new Response(null, { status: 401 });
				}
				return Response.json({ versions: { '1.0.0': { dist: { tarball: tarball(own, other) } } } });
			}
			return opts.own?.(req) ?? new Response(null);
		});
		return { own, other, seen };
	};
	const PACKUMENT = 'own GET /@acme%2fcanon Bearer s';
	const reader = (url: string, token: string | null = 's') =>
		npmRegistryReader(() => (token === null ? { url } : { url, token }), 2000);
	const served = (url: string) => reader(url).served('@acme/canon', '1.0.0');

	test("the packument is asked of the scope's registry with the token, npmjs is never asked", async () => {
		const { own, seen } = registries((base) => `${base}/t.tgz`);
		const outside: string[] = [];
		globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
			if (!String(input).startsWith('http://127.0.0.1:')) outside.push(String(input));
			return realFetch(input, init);
		}) as typeof fetch;
		const asked: string[] = [];
		const reg = npmRegistryReader((name) => (asked.push(name), { url: own, token: 's' }));
		expect(await reg.has('@acme/canon', '1.0.0')).toBe(true);
		expect(await reg.served('@acme/canon', '1.0.0')).toBe('served');
		expect(asked).toStrictEqual(['@acme/canon', '@acme/canon']);
		expect(outside).toStrictEqual([]);
		expect(seen[0]).toBe(PACKUMENT);
	});

	test('an archive on the same origin gets HEAD with the token', async () => {
		const { own, seen } = registries((base) => `${base}/t.tgz`);
		expect(await served(own)).toBe('served');
		expect(seen).toStrictEqual([PACKUMENT, 'own HEAD /t.tgz Bearer s']);
	});

	test('an archive on another origin gets HEAD without the token', async () => {
		const { own, seen } = registries((_, other) => `${other}/t.tgz`);
		expect(await served(own)).toBe('served');
		expect(seen).toStrictEqual([PACKUMENT, 'other HEAD /t.tgz -']);
	});

	test('a 302 to another origin: the first request carries the token, the second does not', async () => {
		let other = '';
		const set = registries((base) => `${base}/t.tgz`, {
			own: () => Response.redirect(`${other}/blob`, 302),
		});
		other = set.other;
		expect(await served(set.own)).toBe('served');
		expect(set.seen).toStrictEqual([PACKUMENT, 'own HEAD /t.tgz Bearer s', 'other HEAD /blob -']);
	});

	/** HEAD answers `head`, GET answers `get`. */
	const byMethod =
		(head: number, get: () => Response): Answer =>
		(req) =>
			req.method === 'HEAD' ? new Response(null, { status: head }) : get();

	test.each([403, 405])(
		'HEAD %d with a token falls back to GET, and its body is not read to the end',
		async (status) => {
			// The GET body never ends: a reader that drains it runs into the timeout.
			const endless = () =>
				new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(1024)) }));
			const { own, seen } = registries((base) => `${base}/t.tgz`, {
				own: byMethod(status, endless),
			});
			expect(await served(own)).toBe('served');
			expect(seen).toStrictEqual([
				PACKUMENT,
				'own HEAD /t.tgz Bearer s',
				'own GET /t.tgz Bearer s',
			]);
		},
	);

	test('HEAD 403 on a foreign origin with a registry token: GET without the token', async () => {
		const { own, seen } = registries((_, other) => `${other}/t.tgz`, {
			other: byMethod(403, () => new Response('x')),
		});
		expect(await served(own)).toBe('served');
		expect(seen).toStrictEqual([PACKUMENT, 'other HEAD /t.tgz -', 'other GET /t.tgz -']);
	});

	test("HEAD 403, GET 404 — 'no-tarball'", async () => {
		const { own } = registries((base) => `${base}/t.tgz`, {
			own: byMethod(403, () => new Response(null, { status: 404 })),
		});
		expect(await served(own)).toBe('no-tarball');
	});

	test('HEAD 403 and GET 403 give an error with the code; HEAD 500 gives an error without GET', async () => {
		const denied = registries((base) => `${base}/t.tgz`, {
			own: byMethod(403, () => new Response(null, { status: 403 })),
		});
		await expect(served(denied.own)).rejects.toThrow(
			'@acme/canon@1.0.0: the tarball URL answered 403',
		);
		const broken = registries((base) => `${base}/t.tgz`, {
			own: byMethod(500, () => new Response('x')),
		});
		await expect(served(broken.own)).rejects.toThrow(
			'@acme/canon@1.0.0: the tarball URL answered 500',
		);
		expect(broken.seen).toStrictEqual([PACKUMENT, 'own HEAD /t.tgz Bearer s']);
	});

	test('a registry without a token and HEAD 403 give an error, no GET is sent', async () => {
		const { own, seen } = registries((base) => `${base}/t.tgz`, {
			open: true,
			own: byMethod(403, () => new Response('x')),
		});
		await expect(reader(own, null).served('@acme/canon', '1.0.0')).rejects.toThrow(
			'@acme/canon@1.0.0: the tarball URL answered 403',
		);
		expect(seen).toStrictEqual(['own GET /@acme%2fcanon -', 'own HEAD /t.tgz -']);
	});

	test.each([401, 403])(
		'packument %d: the refusal names the package and what is wrong with the token',
		async (status) => {
			const url = listen(() => new Response(null, { status }));
			await expect(reader(url).has('@acme/canon', '1.0.0')).rejects.toThrow(
				new Error(`@acme/canon: the registry refused the token (${status})`),
			);
			await expect(reader(url, null).served('@acme/canon', '1.0.0')).rejects.toThrow(
				new Error(`@acme/canon: the registry asks for a token (${status})`),
			);
		},
	);

	test('the token value does not get into the error, even when it is not valid in a header', async () => {
		const { own } = registries((base) => `${base}/t.tgz`);
		const error = await reader(own, 'top\nsecret')
			.has('@acme/canon', '1.0.0')
			.then(
				() => '',
				(e: unknown) => String(e),
			);
		expect(error).toContain('@acme/canon: the registry is unreachable');
		expect(error).not.toContain('secret');
	});

	test("main.ts asks the registry from the job's npmrc with its token", async () => {
		const { own, seen } = registries((base) => `${base}/t.tgz`);
		const dir = mkdtempSync(join(tmpdir(), 'main-registry-'));
		try {
			const npmrc = join(dir, 'npmrc');
			writeFileSync(
				npmrc,
				`@acme:registry=${own}/\n${own.slice('http:'.length)}/:_authToken=\${T}\n`,
			);
			// The command is replaced at load time: instead of it the registry port that main built is asked once.
			const probe = join(dir, 'probe.ts');
			writeFileSync(
				probe,
				`import { plugin } from 'bun';
plugin({
	name: 'command',
	setup(build) {
		build.onLoad({ filter: /[/]src[/]command[.]ts$/ }, () => ({
			loader: 'ts',
			contents: "export const runCommand = async (_, ports) => ((await ports.registry.has('@acme/canon', '1.0.0')) ? 0 : 1);",
		}));
	},
});
const { main } = await import(${JSON.stringify(join(ROOT, 'packages', 'engine', 'src', 'main.ts'))});
await main(new URL(${JSON.stringify(`file://${ACME_ROOT}/`)}));
`,
			);
			const child = Bun.spawn([process.execPath, probe], {
				env: { ...testEnv(), NPM_CONFIG_USERCONFIG: npmrc, T: 's' },
				stdout: 'pipe',
				stderr: 'pipe',
			});
			const [code, err] = await Promise.all([child.exited, new Response(child.stderr).text()]);
			expect({ code, err }).toStrictEqual({ code: 0, err: '' });
			expect(seen).toStrictEqual([PACKUMENT]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
