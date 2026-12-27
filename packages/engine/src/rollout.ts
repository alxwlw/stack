import { createSign } from 'node:crypto';
import { appendFileSync } from 'node:fs';

// The rollout of a release: dispatch the sync workflow of the canon to every repository of the App installations
// that has it active. Imports only `node:*` and engine files that do the same: the job holds the App key and runs
// without installing dependencies. `workflow` is the file name, syncWorkflow(command) of names.ts.
import { stripTagPrefix } from './release.ts';

export interface Installation {
	id: number;
	suspended: boolean;
}

export interface Repository {
	fullName: string;
	defaultBranch: string;
	archived: boolean;
	disabled: boolean;
}

/** A consumer: the repository, the branch of the dispatch, its installation and a token of it. The token is never printed. */
export interface Consumer {
	repo: string;
	ref: string;
	installation: number;
	token: string;
}

export interface Discovery {
	installations: number;
	consumers: Consumer[];
	failed: number;
}

export interface RolloutResult {
	installations: number;
	consumers: number;
	dispatched: number;
	failed: number;
}

/**
 * Walks the installations of the App and collects the consumers: a repository that is not archived, not disabled and
 * has an active sync workflow. A suspended installation is skipped and not counted: its owner switched the App off on
 * purpose. Any failure of the walk is `failed`, without the text of the error (the rule of a public log: the message
 * may name a repository). The error of `getInstallations` is thrown: without the list there is nothing to walk.
 */
export async function discover(
	github: GitHubApi,
	jwt: string,
	workflow: string,
): Promise<Discovery> {
	const installations = (await github.getInstallations(jwt)).filter((i) => !i.suspended);
	const consumers: Consumer[] = [];
	let failed = 0;
	for (const installation of installations) {
		let token: string;
		let repositories: Repository[];
		try {
			token = await github.getInstallationToken(installation.id, jwt);
			repositories = await github.getRepositories(token);
		} catch {
			failed += 1;
			continue;
		}
		for (const repository of repositories) {
			if (repository.archived || repository.disabled) continue;
			try {
				if (await github.isSyncActive(repository.fullName, token, workflow)) {
					consumers.push({
						repo: repository.fullName,
						ref: repository.defaultBranch,
						installation: installation.id,
						token,
					});
				}
			} catch {
				failed += 1;
			}
		}
	}
	return { installations: installations.length, consumers, failed };
}

/** The exit code: a delivery that did not happen and an empty list turn the run red. */
export function exitCode(result: { consumers: number; failed: number }): 0 | 1 {
	return result.failed > 0 || result.consumers === 0 ? 1 : 0;
}

function base64url(input: Buffer | string): string {
	return Buffer.from(input).toString('base64url');
}

/** The JWT of the App (RS256, node:crypto) for `GET /app/installations` and the exchange for installation tokens. */
export function signAppJwt(
	appId: string,
	privateKeyPem: string,
	now: number = Math.floor(Date.now() / 1000),
): string {
	const header = { alg: 'RS256', typ: 'JWT' };
	// iat a minute in the past: tolerance for the clock of the runner drifting from GitHub's, as the App docs say.
	const payload = { iat: now - 60, exp: now + 600, iss: appId };
	const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
	const signature = createSign('RSA-SHA256').update(signingInput).sign(privateKeyPem);
	return `${signingInput}.${base64url(signature)}`;
}

/** The time limit of one request: a hung response is a failure, it does not hold the rollout until the job ends. */
const REQUEST_TIMEOUT_MS = 30_000;

async function githubFetch(
	path: string,
	jwtOrToken: string,
	method: 'GET' | 'POST',
	body?: unknown,
): Promise<Response> {
	return await fetch(`https://api.github.com${path}`, {
		method,
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		headers: {
			authorization: `Bearer ${jwtOrToken}`,
			accept: 'application/vnd.github+json',
			'x-github-api-version': '2022-11-28',
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

async function githubRequest(
	path: string,
	jwtOrToken: string,
	method: 'GET' | 'POST',
	body?: unknown,
) {
	const res = await githubFetch(path, jwtOrToken, method, body);
	if (!res.ok) throw new Error(`GitHub API ${method} ${path}: ${res.status}`);
	return res;
}

/** Reads every page: the next one is asked for while the `link` header carries `rel="next"`. */
async function getPages<T>(
	path: string,
	jwtOrToken: string,
	items: (body: unknown) => T[],
): Promise<T[]> {
	const all: T[] = [];
	for (let page = 1; ; page += 1) {
		const res = await githubRequest(`${path}?per_page=100&page=${page}`, jwtOrToken, 'GET');
		all.push(...items(await res.json()));
		if (!/rel="next"/.test(res.headers.get('link') ?? '')) return all;
	}
}

export async function getInstallations(jwt: string): Promise<Installation[]> {
	return await getPages('/app/installations', jwt, (body) =>
		(body as { id: number; suspended_at: string | null }[]).map((i) => ({
			id: i.id,
			suspended: i.suspended_at !== null,
		})),
	);
}

export async function getInstallationToken(installationId: number, jwt: string): Promise<string> {
	const res = await githubRequest(
		`/app/installations/${installationId}/access_tokens`,
		jwt,
		'POST',
	);
	const body = (await res.json()) as { token: string };
	return body.token;
}

export async function getRepositories(token: string): Promise<Repository[]> {
	return await getPages('/installation/repositories', token, (body) =>
		(
			body as {
				repositories: {
					full_name: string;
					default_branch: string;
					archived: boolean;
					disabled: boolean;
				}[];
			}
		).repositories.map((r) => ({
			fullName: r.full_name,
			defaultBranch: r.default_branch,
			archived: r.archived,
			disabled: r.disabled,
		})),
	);
}

/** 200 and `active` — yes; 200 with another state and 404 — no; any other response is thrown. */
export async function isSyncActive(
	repo: string,
	token: string,
	workflow: string,
): Promise<boolean> {
	const path = `/repos/${repo}/actions/workflows/${workflow}`;
	const res = await githubFetch(path, token, 'GET');
	if (res.status === 404) return false;
	if (!res.ok) throw new Error(`GitHub API GET ${path}: ${res.status}`);
	return ((await res.json()) as { state: string }).state === 'active';
}

export function dispatchRequest(
	version: string,
	ref: string,
): { ref: string; inputs: Record<string, string> } {
	return { ref, inputs: { version } };
}

export async function dispatchSync(
	consumer: Consumer,
	version: string,
	workflow: string,
): Promise<void> {
	await githubRequest(
		`/repos/${consumer.repo}/actions/workflows/${workflow}/dispatches`,
		consumer.token,
		'POST',
		dispatchRequest(version, consumer.ref),
	);
}

export interface RolloutEnv {
	VERSION?: string;
	STACK_BOT_APP_ID?: string;
	STACK_BOT_PRIVATE_KEY?: string;
	/** Consumers in a wave; empty — `DEFAULT_WAVE_SIZE`. */
	ROLLOUT_WAVE_SIZE?: string;
	/** The pause between waves in minutes; empty — `DEFAULT_WAVE_PAUSE_MINUTES`, 0 — no pauses. */
	ROLLOUT_WAVE_PAUSE_MINUTES?: string;
	// The index signature: without it a ProcessEnv fails the weak type check.
	[key: string]: string | undefined;
}

/** The GitHub port: tests pass a fake, production passes `githubApi`. */
export interface GitHubApi {
	signAppJwt(appId: string, key: string): string;
	getInstallations(jwt: string): Promise<Installation[]>;
	getInstallationToken(id: number, jwt: string): Promise<string>;
	getRepositories(token: string): Promise<Repository[]>;
	isSyncActive(repo: string, token: string, workflow: string): Promise<boolean>;
	dispatchSync(consumer: Consumer, version: string, workflow: string): Promise<void>;
}

/** The output of the rollout: `log` is the log of the runner, `summary` is the Job Summary. */
export interface RolloutOutput {
	log(line: string): void;
	summary(line: string): void;
}

export const githubApi: GitHubApi = {
	signAppJwt,
	getInstallations,
	getInstallationToken,
	getRepositories,
	isSyncActive,
	dispatchSync,
};

export function consoleOutput(
	summaryPath: string | undefined,
	log: (line: string) => void = (line) => console.log(line),
): RolloutOutput {
	return {
		log,
		summary: (line) => {
			if (summaryPath) appendFileSync(summaryPath, `${line}\n`);
		},
	};
}

/** The secrets of the App, read the same way for the rollout and for `--list`. */
function readSecrets(env: RolloutEnv): { appId: string; privateKey: string } {
	const appId = env.STACK_BOT_APP_ID;
	const privateKey = env.STACK_BOT_PRIVATE_KEY;
	if (!appId || !privateKey) {
		throw new Error('STACK_BOT_APP_ID/STACK_BOT_PRIVATE_KEY are not set');
	}
	return { appId, privateKey };
}

export const DEFAULT_WAVE_SIZE = 4;
export const DEFAULT_WAVE_PAUSE_MINUTES = 15;

export interface WavePlan {
	size: number;
	pauseMinutes: number;
}

// An integer without a sign or spaces: `Number('')` and `Number(' 4 ')` would give a number, and a typo in a
// repository variable had better stop before the first request than send everything in one wave.
function readWaveNumber(
	name: string,
	raw: string | undefined,
	fallback: number,
	min: number,
): number {
	if (raw === undefined || raw === '') return fallback;
	if (!/^\d+$/.test(raw) || Number(raw) < min) {
		throw new Error(`${name} must be an integer >= ${min}, got '${raw}'`);
	}
	return Number(raw);
}

/** The waves from env: an empty value is the default, a wrong one is an error before the first request. */
export function readWavePlan(env: RolloutEnv): WavePlan {
	return {
		size: readWaveNumber('ROLLOUT_WAVE_SIZE', env.ROLLOUT_WAVE_SIZE, DEFAULT_WAVE_SIZE, 1),
		pauseMinutes: readWaveNumber(
			'ROLLOUT_WAVE_PAUSE_MINUTES',
			env.ROLLOUT_WAVE_PAUSE_MINUTES,
			DEFAULT_WAVE_PAUSE_MINUTES,
			0,
		),
	};
}

/** Cuts the consumers into waves of `size`; the order of the walk is kept. */
export function splitWaves<T>(items: readonly T[], size: number): T[][] {
	const waves: T[][] = [];
	for (let i = 0; i < items.length; i += size) waves.push(items.slice(i, i + size));
	return waves;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A token of an installation lives an hour and the JWT ten minutes, and the pauses between waves outlast both: a
 * later wave takes new ones, one token per installation it has. A consumer whose installation gave no token is left
 * out; the text of the error may name a repository and is dropped.
 */
async function renewTokens(
	github: GitHubApi,
	jwt: string,
	wave: readonly Consumer[],
): Promise<Consumer[]> {
	const tokens = new Map<number, string | undefined>();
	const renewed: Consumer[] = [];
	for (const consumer of wave) {
		const { installation } = consumer;
		if (!tokens.has(installation)) {
			tokens.set(
				installation,
				await github.getInstallationToken(installation, jwt).catch(() => undefined),
			);
		}
		const token = tokens.get(installation);
		if (token !== undefined) renewed.push({ ...consumer, token });
	}
	return renewed;
}

/**
 * The rollout. The errors of `getInstallations` and of signing the JWT are thrown as they are (they name no
 * consumer); failures of the walk and of a dispatch are counted in `failed`, their text is not printed.
 *
 * Consumers are dispatched to in waves (`readWavePlan`) with a pause between them: each dispatch opens a sync PR whose
 * CI runs on the shared runners of the consumers; all at once overload that machine, and tests with a time limit fail
 * from load. One wave — no pause and no lines about waves.
 */
export async function runRollout(
	env: RolloutEnv,
	github: GitHubApi,
	out: RolloutOutput,
	workflow: string,
	wait: (ms: number) => Promise<void> = sleep,
): Promise<RolloutResult> {
	const version = stripTagPrefix(env.VERSION ?? '');
	const { appId, privateKey } = readSecrets(env);
	const plan = readWavePlan(env);

	const jwt = github.signAppJwt(appId, privateKey);
	const discovery = await discover(github, jwt, workflow);
	const waves = splitWaves(discovery.consumers, plan.size);
	let dispatched = 0;
	let failed = discovery.failed;
	for (const [index, wave] of waves.entries()) {
		if (index > 0 && plan.pauseMinutes > 0) {
			out.log(`pause ${plan.pauseMinutes} min before wave ${index + 1}/${waves.length}`);
			await wait(plan.pauseMinutes * 60_000);
		}
		// The first wave follows the walk and goes with the tokens the walk took.
		const ready =
			index === 0 ? wave : await renewTokens(github, github.signAppJwt(appId, privateKey), wave);
		let waveDispatched = 0;
		let waveFailed = wave.length - ready.length;
		for (const consumer of ready) {
			try {
				await github.dispatchSync(consumer, version, workflow);
				waveDispatched += 1;
			} catch {
				// The error, its message included, may name the repository: it is logged nowhere.
				waveFailed += 1;
			}
		}
		dispatched += waveDispatched;
		failed += waveFailed;
		if (waves.length > 1) {
			out.log(
				`wave ${index + 1}/${waves.length}: dispatched ${waveDispatched}, failed ${waveFailed}`,
			);
		}
	}

	const result: RolloutResult = {
		installations: discovery.installations,
		consumers: discovery.consumers.length,
		dispatched,
		failed,
	};
	const line = `installations: ${result.installations}, consumers: ${result.consumers}, dispatched: ${result.dispatched}, failed: ${result.failed}`;
	out.log(line);
	out.summary(line);
	return result;
}

/**
 * `--list`: prints the names of the consumers (the only mode that prints names) and the counters, and dispatches
 * nothing. Refuses in Actions: the log is public. Writes to `log` only, not to `summary`.
 */
export async function listConsumers(
	env: RolloutEnv,
	github: GitHubApi,
	out: RolloutOutput,
	workflow: string,
): Promise<Discovery> {
	if (env.GITHUB_ACTIONS !== undefined) {
		throw new Error('--list prints repository names and does not run in CI');
	}
	const { appId, privateKey } = readSecrets(env);
	const discovery = await discover(github, github.signAppJwt(appId, privateKey), workflow);
	for (const name of discovery.consumers.map((c) => c.repo).toSorted()) out.log(name);
	out.log(
		`installations: ${discovery.installations}, consumers: ${discovery.consumers.length}, failed: ${discovery.failed}`,
	);
	return discovery;
}
