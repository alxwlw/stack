import { createSign } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import { stripTagPrefix } from '../packages/engine/src/release.ts';

export const DISPATCH_WORKFLOW = 'stack-sync.yml';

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

/** Потребитель: репозиторий, ветка вызова и токен его установки. Токен нигде не печатается. */
export interface Consumer {
	repo: string;
	ref: string;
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
 * Обходит установки приложения и собирает потребителей: репозиторий не архивный, не выключенный
 * и с активным workflow синхронизации. Приостановленная установка пропускается и не считается: её
 * владелец выключил приложение намеренно. Любой сбой обхода — `failed`, без текста ошибки
 * (правило публичного лога: имя репозитория может быть в сообщении). Ошибка `getInstallations`
 * пробрасывается: без списка установок обходить нечего.
 */
export async function discover(github: GitHubApi, jwt: string): Promise<Discovery> {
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
				if (await github.isSyncActive(repository.fullName, token)) {
					consumers.push({ repo: repository.fullName, ref: repository.defaultBranch, token });
				}
			} catch {
				failed += 1;
			}
		}
	}
	return { installations: installations.length, consumers, failed };
}

/** Код выхода: недоставка и пустой список красят прогон. */
export function exitCode(result: { consumers: number; failed: number }): 0 | 1 {
	return result.failed > 0 || result.consumers === 0 ? 1 : 0;
}

function base64url(input: Buffer | string): string {
	return Buffer.from(input).toString('base64url');
}

/** JWT приложения (RS256, node:crypto) для `GET /app/installations` и обмена на токены установок. */
export function signAppJwt(
	appId: string,
	privateKeyPem: string,
	now: number = Math.floor(Date.now() / 1000),
): string {
	const header = { alg: 'RS256', typ: 'JWT' };
	// iat в прошлом на минуту — терпимость к рассинхрону часов раннера с GitHub, как в доке App.
	const payload = { iat: now - 60, exp: now + 600, iss: appId };
	const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
	const signature = createSign('RSA-SHA256').update(signingInput).sign(privateKeyPem);
	return `${signingInput}.${base64url(signature)}`;
}

/** Срок одного запроса: зависший ответ считается сбоем, а не держит рассылку до конца задачи. */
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

/** Читает все страницы: следующая запрашивается, пока заголовок `link` несёт `rel="next"`. */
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

/** 200 и `active` — да; 200 с другим состоянием и 404 — нет; любой другой ответ — исключение. */
export async function isSyncActive(repo: string, token: string): Promise<boolean> {
	const path = `/repos/${repo}/actions/workflows/${DISPATCH_WORKFLOW}`;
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

export async function dispatchSync(consumer: Consumer, version: string): Promise<void> {
	await githubRequest(
		`/repos/${consumer.repo}/actions/workflows/${DISPATCH_WORKFLOW}/dispatches`,
		consumer.token,
		'POST',
		dispatchRequest(version, consumer.ref),
	);
}

export interface RolloutEnv {
	VERSION?: string;
	STACK_BOT_APP_ID?: string;
	STACK_BOT_PRIVATE_KEY?: string;
	/** Потребителей в волне; пусто — `DEFAULT_WAVE_SIZE`. */
	ROLLOUT_WAVE_SIZE?: string;
	/** Пауза между волнами в минутах; пусто — `DEFAULT_WAVE_PAUSE_MINUTES`, 0 — без пауз. */
	ROLLOUT_WAVE_PAUSE_MINUTES?: string;
	// Индексная сигнатура: `process.env` (ProcessEnv) иначе не проходит проверку слабого типа.
	[key: string]: string | undefined;
}

/** Порт GitHub: тесты подставляют фейк, прод — `githubApi`. */
export interface GitHubApi {
	signAppJwt(appId: string, key: string): string;
	getInstallations(jwt: string): Promise<Installation[]>;
	getInstallationToken(id: number, jwt: string): Promise<string>;
	getRepositories(token: string): Promise<Repository[]>;
	isSyncActive(repo: string, token: string): Promise<boolean>;
	dispatchSync(consumer: Consumer, version: string): Promise<void>;
}

/** Вывод рассылки: `log` — лог раннера, `summary` — Job Summary. */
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

export function consoleOutput(summaryPath: string | undefined): RolloutOutput {
	return {
		log: (line) => console.log(line),
		summary: (line) => {
			if (summaryPath) appendFileSync(summaryPath, `${line}\n`);
		},
	};
}

/** Секреты приложения — общее чтение для рассылки и `--list`. */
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

// Целое без знака и пробелов: `Number('')` и `Number(' 4 ')` дали бы число, а опечатку в переменной
// репозитория лучше остановить до первого запроса, чем разослать всё одной волной.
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

/** Волны рассылки из env: пустое значение — значение по умолчанию, неверное — ошибка до запросов. */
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

/** Режет потребителей на волны по `size`, порядок обхода сохраняется. */
export function splitWaves<T>(items: readonly T[], size: number): T[][] {
	const waves: T[][] = [];
	for (let i = 0; i < items.length; i += size) waves.push(items.slice(i, i + size));
	return waves;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Вход рассылки. Ошибки `getInstallations` и подписи JWT пробрасываются как есть (имени
 * потребителя в них нет); сбои обхода и вызова считаются в `failed`, их текст не печатается.
 *
 * Потребители получают вызов волнами (`readWavePlan`) с паузой между ними: каждый вызов открывает
 * sync-PR, и его CI идёт на общих раннерах потребителей; все разом перегружают машину раннеров, и
 * тесты с тайм-аутом падают от нагрузки. Одна волна — ни паузы, ни строк о волнах.
 */
export async function runRollout(
	env: RolloutEnv,
	github: GitHubApi,
	out: RolloutOutput,
	wait: (ms: number) => Promise<void> = sleep,
): Promise<RolloutResult> {
	const version = stripTagPrefix(env.VERSION ?? '');
	const { appId, privateKey } = readSecrets(env);
	const plan = readWavePlan(env);

	const jwt = github.signAppJwt(appId, privateKey);
	const discovery = await discover(github, jwt);
	const waves = splitWaves(discovery.consumers, plan.size);
	let dispatched = 0;
	let failed = discovery.failed;
	for (const [index, wave] of waves.entries()) {
		if (index > 0 && plan.pauseMinutes > 0) {
			out.log(`pause ${plan.pauseMinutes} min before wave ${index + 1}/${waves.length}`);
			await wait(plan.pauseMinutes * 60_000);
		}
		let waveDispatched = 0;
		let waveFailed = 0;
		for (const consumer of wave) {
			try {
				await github.dispatchSync(consumer, version);
				waveDispatched += 1;
			} catch {
				// Ошибка (в т.ч. её message) может нести имя репозитория — не логируем её нигде.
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
 * `--list`: печатает имена потребителей (единственный режим, где имена выводятся) и счётчики, ничего
 * не вызывает. В Actions отказывается: журнал публичный. Только `log`, `summary` не трогается.
 */
export async function listConsumers(
	env: RolloutEnv,
	github: GitHubApi,
	out: RolloutOutput,
): Promise<Discovery> {
	if (env.GITHUB_ACTIONS !== undefined) {
		throw new Error('--list prints repository names and does not run in CI');
	}
	const { appId, privateKey } = readSecrets(env);
	const discovery = await discover(github, github.signAppJwt(appId, privateKey));
	for (const name of discovery.consumers.map((c) => c.repo).toSorted()) out.log(name);
	out.log(
		`installations: ${discovery.installations}, consumers: ${discovery.consumers.length}, failed: ${discovery.failed}`,
	);
	return discovery;
}

/** Разбор аргументов: без них — рассылка, ровно `--list` — список, остальное — ошибка до запросов. */
export async function run(
	argv: string[],
	env: RolloutEnv,
	github: GitHubApi,
	out: RolloutOutput,
): Promise<0 | 1> {
	if (argv.length === 0) return exitCode(await runRollout(env, github, out));
	if (argv.length === 1 && argv[0] === '--list') {
		const discovery = await listConsumers(env, github, out);
		return exitCode({ consumers: discovery.consumers.length, failed: discovery.failed });
	}
	throw new Error(`unknown arguments: ${argv.join(' ')}`);
}

if (import.meta.main) {
	process.exitCode = await run(
		process.argv.slice(2),
		process.env,
		githubApi,
		consoleOutput(process.env.GITHUB_STEP_SUMMARY),
	);
}
