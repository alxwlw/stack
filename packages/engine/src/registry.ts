// Reading a package registry and waiting until versions appear in it. Imports only `node:*` (here nothing but a
// type): the rollout job runs without installing dependencies (docs/release.md), and the release script and the
// package command wait for the registry with the same code.
import type { RegistryTarget } from './npmrc.ts';

/**
 * The reading port of the registry: a registry of the npm protocol in production, a fake in tests. Two methods for two questions.
 * `has` — "the version is already published" (the packument lists it): by it `publishAll` skips the package
 * on a rerun of the tag. `served` — "what is seen for the version", one of the three `Served` states; only
 * `'served'` can be installed (the packument lists it and the tarball is served): publishing is awaited by it.
 * `has` and `served` differ while the CDN lags: in rollout 1.12.0 the packument already showed the version,
 * but the tarball answered 404.
 */
export interface Registry {
	has(name: string, version: string): Promise<boolean>;
	served(name: string, version: string): Promise<Served>;
}

/**
 * What is seen for a version. `'served'` — the version's `dist.tarball` answered 2xx. `'unlisted'` — the packument
 * has no string `dist.tarball` for the version: no package (404), no version, or it has no `dist.tarball`.
 * `'no-tarball'` — the tarball URL is known and answered 404. The answer is that of HEAD; when a registry with a
 * token answers HEAD 403 or 405, it is that of the GET that follows.
 */
export type Served = 'served' | 'unlisted' | 'no-tarball';

export interface Wanted {
	readonly name: string;
	readonly version: string;
}

export interface WaitOptions {
	attempts: number;
	intervalMs: number;
	sleep?: (ms: number) => Promise<void>;
}

// Abbreviated document: bun sends the same Accept on install, and the CDN serves the same record.
const ACCEPT = 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*';

interface Packument {
	versions?: Record<string, { dist?: { tarball?: unknown } } | undefined>;
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Reads the abbreviated packument; 404 is `undefined` (the package is not in the registry). */
async function readPackument(
	name: string,
	{ url, token }: RegistryTarget,
	timeoutMs: number,
): Promise<Packument | undefined> {
	let res: Response;
	try {
		res = await fetch(`${url}/${name.replace('/', '%2f')}`, {
			headers: { Accept: ACCEPT, ...(token === undefined ? {} : bearer(token)) },
			// Otherwise a hung connection holds the release job forever.
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (e) {
		throw new Error(
			`${name}: the registry is unreachable: ${e instanceof Error ? e.message : String(e)}`,
		);
	}
	if (res.status === 404) return undefined;
	// Not "not published yet": a version check that cannot read must not lead to a publication.
	if (res.status === 401 || res.status === 403) {
		const why = token === undefined ? 'asks for a token' : 'refused the token';
		throw new Error(`${name}: the registry ${why} (${res.status})`);
	}
	if (!res.ok) throw new Error(`${name}: the registry answered ${res.status}`);
	let body: unknown;
	try {
		body = await res.json();
	} catch (e) {
		// A non-JSON 200 or a body cut off by abort: without the package name the log does not say what to fix.
		throw new Error(
			`${name}: unreadable answer of the registry: ${e instanceof Error ? e.message : String(e)}`,
		);
	}
	// A 200 with `null` or an array is not a packument: silently reading it as "no versions" would mean taking a
	// broken answer for "not published yet". The check is outside the `try` above so the prefix is not doubled.
	if (typeof body !== 'object' || body === null || Array.isArray(body)) {
		throw new Error(`${name}: unreadable answer of the registry: not an object`);
	}
	return body;
}

/** `target` names the registry of a package and its token: the npmrc of the job in production. */
export function npmRegistryReader(
	target: (name: string) => RegistryTarget,
	timeoutMs = 30_000,
): Registry {
	return {
		async has(name, version) {
			const doc = await readPackument(name, target(name), timeoutMs);
			return doc?.versions?.[version] !== undefined;
		},
		async served(name, version) {
			const registry = target(name);
			const doc = await readPackument(name, registry, timeoutMs);
			const tarball = doc?.versions?.[version]?.dist?.tarball;
			if (typeof tarball !== 'string') return 'unlisted';
			// Exactly dist.tarball from the packument and no query of ours: the probe must see what npm install sees.
			// The token goes only to the origin of its registry; on a redirect to another origin fetch drops it.
			const ask = async (method: 'HEAD' | 'GET'): Promise<Response> => {
				try {
					const own =
						registry.token !== undefined && new URL(tarball).origin === new URL(registry.url).origin
							? { headers: bearer(registry.token) }
							: {};
					return await fetch(tarball, { method, signal: AbortSignal.timeout(timeoutMs), ...own });
				} catch (e) {
					throw new Error(
						`${name}@${version}: the tarball is unreachable: ${e instanceof Error ? e.message : String(e)}`,
					);
				}
			};
			// HEAD on the tarball is sent only once the packument already lists the version. A probe before publication
			// could cache a 404 for the tarball URL in the CDN, and `npm install` after publication would get that 404.
			let res = await ask('HEAD');
			// A registry with a token may serve a tarball to GET only (a signed storage URL, for one). The body is
			// not read.
			if (registry.token !== undefined && (res.status === 403 || res.status === 405)) {
				res = await ask('GET');
				await res.body?.cancel();
			}
			if (res.status === 404) return 'no-tarball';
			if (!res.ok) throw new Error(`${name}@${version}: the tarball URL answered ${res.status}`);
			return 'served';
		},
	};
}

/** A waiting record with the reason of the last attempt. */
interface Pending extends Wanted {
	readonly why: string;
}

/** Waits until all records are in the registry at their version and serve the tarball; ready ones are not re-asked. */
export async function waitVisible(
	wanted: readonly Wanted[],
	registry: Registry,
	opts: WaitOptions,
): Promise<void> {
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	let pending: readonly Pending[] = wanted.map((w) => ({ ...w, why: '' }));
	for (let i = 1; i <= opts.attempts; i++) {
		const left: Pending[] = [];
		for (const w of pending) {
			// A registry failure (5xx, network) means "not seen yet" on this attempt; its message is the reason.
			// The reader throws only Error, so the `as Error` cast is correct.
			let why: string;
			try {
				const state = await registry.served(w.name, w.version);
				if (state === 'served') {
					console.log(`${w.name}@${w.version} is in the registry`);
					continue;
				}
				why =
					state === 'unlisted'
						? 'not in the packument'
						: 'in the packument, but the tarball is not served';
			} catch (e) {
				why = (e as Error).message;
			}
			left.push({ ...w, why });
		}
		pending = left;
		if (pending.length === 0) return;
		if (i < opts.attempts) await sleep(opts.intervalMs);
	}
	throw new Error(
		`not in the registry after ${opts.attempts} attempts: ${pending.map((p) => `${p.name}@${p.version} (${p.why})`).join(', ')}`,
	);
}
