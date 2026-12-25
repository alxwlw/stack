// @ts-check
// JavaScript-action, а не composite: только у него есть `post`, который GitHub запускает в конце джобы и после её
// падения. И не `services:`: там порт публикуется на машине, а раннер, который сам работает в контейнере, его не видит.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

import {
	annotation,
	docker,
	outcome,
	readInputs,
	removeContainer,
	runnerNetwork,
	selfId,
} from './lib.mjs';

/** @typedef {import('./lib.mjs').Inputs} Inputs */

const PAUSE_MS = 500;
const PROBE_MS = 5000;

/** @returns {string | undefined} */
function findNetwork() {
	let mountinfo = '';
	try {
		mountinfo = readFileSync('/proc/self/mountinfo', 'utf8');
	} catch {
		// Раннер не на Linux: остаётся имя машины.
	}
	const run = docker(
		[
			'container',
			'inspect',
			'--format',
			'{{json .NetworkSettings.Networks}}',
			selfId(mountinfo, hostname()),
		],
		{ timeout: 30_000 },
	);
	const error = /** @type {NodeJS.ErrnoException | undefined} */ (run.error);
	if (error?.code === 'ENOENT') throw new Error('на раннере нет docker');
	// Без ответа нельзя решить, где раннер: принять его за машину значит опубликовать порт, которого он не увидит.
	if (run.status === null) throw new Error(`docker не ответил: ${error?.code ?? run.signal}`);
	// Такого контейнера нет — раннер на машине.
	return run.status === 0 ? runnerNetwork(JSON.parse(run.stdout)) : undefined;
}

/**
 * @param {string} url
 * @param {number} limit
 * @returns {Promise<string | undefined>} undefined — готов, иначе что ответила проба
 */
async function probeUrl(url, limit) {
	try {
		const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(limit) });
		await response.body?.cancel();
		return response.ok ? undefined : `статус HTTP ${response.status}`;
	} catch (e) {
		const error = /** @type {Error & { cause?: NodeJS.ErrnoException }} */ (e);
		// У части отказов fetch (`bad port`) кода нет, а причина есть только в тексте.
		return `код ошибки ${error.cause?.code ?? error.cause?.message ?? error.name}`;
	}
}

/**
 * @param {string} name
 * @param {string | undefined} network
 * @param {Inputs} inputs
 */
async function waitReady(name, network, inputs) {
	const started = Date.now();
	const deadline = started + inputs.timeout * 1000;
	let address = network === undefined ? undefined : { host: name, port: inputs.port };
	let last = '';
	/**
	 * Проба, которую оборвал остаток timeout, ничего не говорит о контейнере и ответ прежней не заменяет.
	 *
	 * @param {string} failed
	 * @param {number} at
	 * @param {number} limit
	 */
	const note = (failed, at, limit) => {
		// Таймер обрыва может сработать на миллисекунды раньше предела.
		const cut = limit < PROBE_MS && Date.now() - at >= limit - 5;
		if (last === '' || !cut) last = failed;
	};
	for (;;) {
		const limit = Math.max(1, Math.min(PROBE_MS, deadline - Date.now()));
		// Порт на машине спрашивается здесь же: у контейнера, который уже упал, `docker port` отвечает отказом,
		// и причину назовёт проверка состояния ниже.
		if (address === undefined) {
			const at = Date.now();
			const run = docker(['port', name, `${inputs.port}/tcp`], { timeout: limit });
			const port = run.status === 0 ? /:(\d+)\s*$/m.exec(run.stdout)?.[1] : undefined;
			if (port === undefined) note(`docker port: ${outcome(run)}`, at, limit);
			else address = { host: '127.0.0.1', port: Number(port) };
		}
		if (address !== undefined) {
			const at = Date.now();
			let failed;
			if (inputs.healthCmd === '') {
				failed = await probeUrl(`http://${address.host}:${address.port}${inputs.healthUrl}`, limit);
			} else {
				const run = docker(['exec', name, 'sh', '-c', inputs.healthCmd], { timeout: limit });
				failed = run.status === 0 ? undefined : outcome(run);
			}
			if (failed === undefined) return { ...address, seconds: (Date.now() - started) / 1000 };
			note(failed, at, limit);
		}
		const state = docker(
			['container', 'inspect', '--format', '{{.State.Running}} {{.State.ExitCode}}', name],
			{ timeout: 10_000 },
		);
		const [running, code] = (state.stdout ?? '').trim().split(' ');
		if (state.status === 0 && running === 'false') {
			throw new Error(`контейнер остановился до готовности, код выхода ${code}`);
		}
		const rest = deadline - Date.now();
		await sleep(Math.max(0, Math.min(PAUSE_MS, rest)));
		// Решение по остатку до паузы: таймер может сработать раньше на миллисекунду, и за последней паузой пошла бы
		// лишняя проба.
		if (rest <= PAUSE_MS) {
			throw new Error(`контейнер не готов за ${inputs.timeout} с; последняя проба: ${last}`);
		}
	}
}

/**
 * Асинхронно, в отличие от остальных вызовов: отмена джобы приходит сигналом одному node, и осиротевший
 * `docker run` докачал бы образ и создал контейнер уже после уборки.
 *
 * @param {string[]} args
 * @returns {Promise<string | number | undefined>} undefined — запущен, иначе код, сигнал или код ошибки
 */
function dockerRun(args) {
	return new Promise((resolve) => {
		/** @type {number | undefined} */
		let cancelled;
		/** @param {NodeJS.Signals} signal */
		const cancel = (signal) => {
			cancelled = signal === 'SIGINT' ? 130 : 143;
			// Принятый демоном create смерть CLI не отменяет: по этой пометке post дождётся контейнера и уберёт его.
			appendFileSync(String(process.env.GITHUB_STATE), 'cancelled=1\n');
			// SIGKILL: раннер даёт секунды.
			child.kill('SIGKILL');
		};
		/** @param {string | number | undefined} failed */
		const finish = (failed) => {
			// Дальше нужна смерть по сигналу по умолчанию: обработчик ждал бы конца синхронной пробы.
			process.off('SIGINT', cancel);
			process.off('SIGTERM', cancel);
			if (cancelled !== undefined) process.exit(cancelled);
			resolve(failed);
		};
		process.on('SIGINT', cancel);
		process.on('SIGTERM', cancel);
		// stdout — только id контейнера; stderr в лог шага: там скачивание образа и причина отказа.
		const child = spawn('docker', args, { stdio: ['ignore', 'ignore', 'inherit'] });
		child.on('error', (e) => finish(/** @type {NodeJS.ErrnoException} */ (e).code));
		child.on('exit', (status, signal) =>
			finish(status === 0 ? undefined : (status ?? signal ?? undefined)),
		);
	});
}

/** @param {string} name */
function printLogs(name) {
	// Строка лога вида `::error::` не должна стать командой раннера.
	const token = randomBytes(16).toString('hex');
	process.stdout.write(`::stop-commands::${token}\n`);
	// Оба потока контейнера — в stdout: иначе stderr вышел бы мимо блока.
	docker(['logs', '--tail', '200', name], { timeout: 30_000, stdio: ['ignore', 1, 1] });
	process.stdout.write(`\n::${token}::\n`);
}

async function main() {
	const inputs = readInputs(process.env);
	const network = findNetwork();
	const name = `stack-sidecar-${randomBytes(6).toString('hex')}`;
	const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_JOB, GITHUB_STATE, GITHUB_OUTPUT } = process.env;
	// Имя — до `docker run`: отменённую джобу и упавший запуск post убирает по нему.
	appendFileSync(String(GITHUB_STATE), `name=${name}\n`);
	const failed = await dockerRun([
		'run',
		'--detach',
		'--name',
		name,
		'--label',
		`stack.sidecar=${GITHUB_REPOSITORY}/${GITHUB_RUN_ID}/${GITHUB_JOB}`,
		...(network === undefined
			? ['--publish', `127.0.0.1::${inputs.port}`]
			: ['--network', network]),
		...inputs.env.flatMap((line) => ['--env', line]),
		...inputs.options,
		inputs.image,
		...inputs.args,
	]);
	try {
		if (failed !== undefined) throw new Error(`docker run завершился с кодом ${failed}`);
		const { host, port, seconds } = await waitReady(name, network, inputs);
		appendFileSync(String(GITHUB_OUTPUT), `host=${host}\nport=${port}\n`);
		console.log(
			`sidecar: ${name} (${inputs.image}) готов за ${seconds.toFixed(1)} с: ${host}:${port}`,
		);
	} catch (e) {
		printLogs(name);
		await removeContainer(name);
		throw e;
	}
}

try {
	await main();
} catch (e) {
	// Только message: у ошибок запуска процесса в остальных полях лежат аргументы вместе со значениями env.
	console.log(annotation('error', e instanceof Error ? e.message : String(e)));
	process.exitCode = 1;
}
