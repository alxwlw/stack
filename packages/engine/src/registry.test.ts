import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { npmRegistryReader, type Registry, waitVisible } from './registry.ts';
import { ROOT, testEnv } from './testkit.ts';
import { ACME_ROOT } from './testkit-acme.ts';

const npmjs = () => ({ url: 'https://registry.npmjs.org' });

/**
 * Фейковый реестр: `served` читает множество пар имя и версия, `visibleAfter` — сколько опросов запись «не видна».
 * `has` waitVisible звать не должен: он пишет в журнал, и точный список журнала это ловит.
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

	test('пустой список — разрешается без опроса и без sleep', async () => {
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

	test('каждая запись опрашивается своей версией', async () => {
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

	test('попытки кончились — ошибка называет имя@версию каждой невидимой записи, sleep между попытками', async () => {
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

	test('всё видно с первой попытки — один опрос на запись', async () => {
		const { registry, calls } = fakeRegistry({ present: ['@x/a@1.0.0', '@x/b@1.0.0'] });
		await waitVisible(wanted('@x/a', '@x/b'), registry, {
			attempts: 5,
			intervalMs: 1,
			sleep: noSleep,
		});
		expect(calls).toEqual(['served @x/a@1.0.0', 'served @x/b@1.0.0']);
	});

	test('пакет появился на третьей попытке — видимые не опрашиваются повторно', async () => {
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

	test('без подставного sleep: версия видна на 2-м опросе — разрешается', async () => {
		const { registry, calls } = fakeRegistry({ visibleAfter: { '@x/a': 2 } });
		await waitVisible(wanted('@x/a'), registry, { attempts: 3, intervalMs: 1 });
		expect(calls).toEqual(['served @x/a@1.0.0', 'served @x/a@1.0.0']);
	});
});

describe('waitVisible: сбои реестра', () => {
	const noSleep = (): Promise<void> => Promise.resolve();

	test("served бросает на первой попытке и отдаёт 'served' на второй — ожидание завершается", async () => {
		let n = 0;
		const registry: Registry = {
			has: () => Promise.resolve(false),
			served: () => (++n === 1 ? Promise.reject(new Error('500')) : Promise.resolve('served')),
		};
		await waitVisible(wanted('@x/a'), registry, { attempts: 3, intervalMs: 1, sleep: noSleep });
		expect(n).toBe(2);
	});

	test('served бросает всегда — после попыток ошибка перечисляет запись', async () => {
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

describe('waitVisible: причина провала', () => {
	test('причина — последней попытки', async () => {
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

	test('tarball 404 до конца попыток — не «готово»', async () => {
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

	test('200 с версией — true, 200 без версии — false, 404 — false, 500 — throw', async () => {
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

	test('зависший запрос обрывается по таймауту — throw с именем пакета', async () => {
		// Фейковый fetch не отвечает никогда, но уважает signal — как настоящий. Страховка: без
		// signal он сам отклоняется через 2 с, и тест краснеет по содержимому, а не виснет.
		globalThis.fetch = ((_: unknown, init?: RequestInit) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
				setTimeout(() => reject(new Error('сигнал не сработал')), 2000);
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

	test('200 не-JSON — throw с именем пакета, а не голый JSON Parse error', async () => {
		stub(new Response('<html>', { status: 200 }));
		await expect(reg.has('@test/stack', '1.2.3')).rejects.toThrow(
			/^@test\/stack: unreadable answer of the registry: JSON/,
		);
	});

	test('200 с телом не объект (null, [], 7, "x") — has и served бросают с именем пакета, HEAD не уходит', async () => {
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

	test('сбой сети — throw с именем пакета', async () => {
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
	/** `fetch` различает запрос по URL: packument — JSON, tarball — заданный ответ; журнал `МЕТОД url`. */
	const stub = (opts: { packument?: Response; tarball?: Response | Error }): string[] => {
		const log: string[] = [];
		globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			// Метка «+headers» на HEAD: проба не должна нести своих заголовков (кэш-заголовки ломают смысл замера).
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
			return Promise.reject(new Error(`неожиданный запрос ${url}`));
		}) as typeof fetch;
		return log;
	};
	const reg = npmRegistryReader(npmjs);

	test("версия в packument, tarball 200 — 'served'; HEAD уходит ровно на dist.tarball", async () => {
		const log = stub({ tarball: new Response(null, { status: 200 }) });
		expect(await reg.served('@test/stack', '1.2.3')).toBe('served');
		expect(log).toStrictEqual([`GET ${PACKUMENT_URL}`, `HEAD ${tarballUrl}`]);
	});

	test("tarball 404 — 'no-tarball'", async () => {
		stub({ tarball: new Response(null, { status: 404 }) });
		expect(await reg.served('@test/stack', '1.2.3')).toBe('no-tarball');
	});

	test("версии нет в packument — 'unlisted', HEAD не уходит", async () => {
		const log = stub({});
		expect(await reg.served('@test/stack', '9.9.9')).toBe('unlisted');
		expect(log).toStrictEqual([`GET ${PACKUMENT_URL}`]);
	});

	test("packument 404 — 'unlisted', HEAD не уходит", async () => {
		const log = stub({ packument: new Response('{}', { status: 404 }) });
		expect(await reg.served('@test/stack', '1.2.3')).toBe('unlisted');
		expect(log).toStrictEqual([`GET ${PACKUMENT_URL}`]);
	});

	test("у версии нет dist.tarball или он не строка — 'unlisted', HEAD не уходит", async () => {
		for (const body of [
			'{"versions":{"1.2.3":{}}}',
			'{"versions":{"1.2.3":{"dist":{"tarball":7}}}}',
		]) {
			const log = stub({ packument: new Response(body, { status: 200 }) });
			expect(await reg.served('@test/stack', '1.2.3')).toBe('unlisted');
			expect(log).toStrictEqual([`GET ${PACKUMENT_URL}`]);
		}
	});

	test('tarball 500 — throw с @test/stack@1.2.3', async () => {
		stub({ tarball: new Response(null, { status: 500 }) });
		await expect(reg.served('@test/stack', '1.2.3')).rejects.toThrow(
			'@test/stack@1.2.3: the tarball URL answered 500',
		);
	});

	test('сбой сети на HEAD — throw с @test/stack@1.2.3', async () => {
		stub({ tarball: new Error('ECONNRESET') });
		await expect(reg.served('@test/stack', '1.2.3')).rejects.toThrow(
			'@test/stack@1.2.3: the tarball is unreachable: ECONNRESET',
		);
	});

	test('зависший HEAD обрывается по таймауту — throw', async () => {
		// Packument отвечает сразу, HEAD не отвечает никогда, но уважает signal — как настоящий fetch.
		// Страховка: без signal он сам отклоняется через 2 с, и тест краснеет по содержимому, а не виснет.
		globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
			if (String(input) === PACKUMENT_URL) {
				return Promise.resolve(new Response(withTarball, { status: 200 }));
			}
			return new Promise((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
				setTimeout(() => reject(new Error('сигнал не сработал')), 2000);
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

describe('npmRegistryReader: закрытый реестр', () => {
	const realFetch = globalThis.fetch;
	const servers: ReturnType<typeof Bun.serve>[] = [];
	afterEach(async () => {
		globalThis.fetch = realFetch;
		await Promise.all(servers.splice(0).map((s) => s.stop(true)));
	});

	type Answer = (req: Request) => Response;
	// Пути самих тестов. Посторонний локальный процесс может прислать `GET /` на новый порт: такой запрос получает
	// 404 и в журнал не идёт.
	const OWN_PATH = /^[/](?:@acme|t[.]tgz$|blob$)/;
	const listen = (answer: Answer) => {
		const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: answer });
		servers.push(server);
		return `http://127.0.0.1:${server.port}`;
	};
	/**
	 * Реестр и второй сервер. Реестр требует `Bearer s` на packument; архив лежит по `tarball(свой, чужой)`.
	 * `seen` — каждый запрос: сервер, метод, путь и Authorization.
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

	test('packument спрошен у реестра области с токеном, npmjs не спрошен ни разу', async () => {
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

	test('архив на том же origin — HEAD с токеном', async () => {
		const { own, seen } = registries((base) => `${base}/t.tgz`);
		expect(await served(own)).toBe('served');
		expect(seen).toStrictEqual([PACKUMENT, 'own HEAD /t.tgz Bearer s']);
	});

	test('архив на другом origin — HEAD без токена', async () => {
		const { own, seen } = registries((_, other) => `${other}/t.tgz`);
		expect(await served(own)).toBe('served');
		expect(seen).toStrictEqual([PACKUMENT, 'other HEAD /t.tgz -']);
	});

	test('302 на другой origin: первый запрос с токеном, второй без него', async () => {
		let other = '';
		const set = registries((base) => `${base}/t.tgz`, {
			own: () => Response.redirect(`${other}/blob`, 302),
		});
		other = set.other;
		expect(await served(set.own)).toBe('served');
		expect(set.seen).toStrictEqual([PACKUMENT, 'own HEAD /t.tgz Bearer s', 'other HEAD /blob -']);
	});

	/** HEAD отвечает `head`, GET — `get`. */
	const byMethod =
		(head: number, get: () => Response): Answer =>
		(req) =>
			req.method === 'HEAD' ? new Response(null, { status: head }) : get();

	test.each([403, 405])('HEAD %d при токене — GET, и его тело не вычитывается', async (status) => {
		// Тело GET не кончается: вычитывающий его читатель упрётся в таймаут.
		const endless = () =>
			new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(1024)) }));
		const { own, seen } = registries((base) => `${base}/t.tgz`, {
			own: byMethod(status, endless),
		});
		expect(await served(own)).toBe('served');
		expect(seen).toStrictEqual([PACKUMENT, 'own HEAD /t.tgz Bearer s', 'own GET /t.tgz Bearer s']);
	});

	test('HEAD 403 на чужом origin при токене реестра — GET без токена', async () => {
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

	test('HEAD 403, GET 403 — ошибка с кодом; HEAD 500 — ошибка без GET', async () => {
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

	test('реестр без токена, HEAD 403 — ошибка, GET не идёт', async () => {
		const { own, seen } = registries((base) => `${base}/t.tgz`, {
			open: true,
			own: byMethod(403, () => new Response('x')),
		});
		await expect(reader(own, null).served('@acme/canon', '1.0.0')).rejects.toThrow(
			'@acme/canon@1.0.0: the tarball URL answered 403',
		);
		expect(seen).toStrictEqual(['own GET /@acme%2fcanon -', 'own HEAD /t.tgz -']);
	});

	test.each([401, 403])('packument %d — отказ называет пакет и что с токеном', async (status) => {
		const url = listen(() => new Response(null, { status }));
		await expect(reader(url).has('@acme/canon', '1.0.0')).rejects.toThrow(
			new Error(`@acme/canon: the registry refused the token (${status})`),
		);
		await expect(reader(url, null).served('@acme/canon', '1.0.0')).rejects.toThrow(
			new Error(`@acme/canon: the registry asks for a token (${status})`),
		);
	});

	test('значение токена не попадает в ошибку, даже когда оно не годится в заголовок', async () => {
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

	test('main.ts спрашивает реестр из npmrc джобы с его токеном', async () => {
		const { own, seen } = registries((base) => `${base}/t.tgz`);
		const dir = mkdtempSync(join(tmpdir(), 'main-registry-'));
		try {
			const npmrc = join(dir, 'npmrc');
			writeFileSync(
				npmrc,
				`@acme:registry=${own}/\n${own.slice('http:'.length)}/:_authToken=\${T}\n`,
			);
			// Команда подменена на загрузке: вместо неё порт реестра, который собрал main, спрашивается один раз.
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
