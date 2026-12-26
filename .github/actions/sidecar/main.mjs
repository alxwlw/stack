// @ts-check
// A JavaScript action, not a composite one: only it has `post`, which GitHub runs at the end of the job, also after the
// job has failed. Nor `services:`: there the port is published on the machine, and a runner in a container misses it.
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
		// The runner is not on Linux: the host name is what is left.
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
	if (error?.code === 'ENOENT') throw new Error('there is no docker on the runner');
	// With no answer the runner cannot be placed: assuming it is on the machine would publish a port it cannot see.
	if (run.status === null) throw new Error(`docker did not answer: ${error?.code ?? run.signal}`);
	// A nonzero exit is read as "no such container": the runner is on the machine. An unreachable daemon ends here too.
	return run.status === 0 ? runnerNetwork(JSON.parse(run.stdout)) : undefined;
}

/**
 * @param {string} url
 * @param {number} limit
 * @returns {Promise<string | undefined>} undefined: ready, otherwise what the probe got
 */
async function probeUrl(url, limit) {
	try {
		const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(limit) });
		await response.body?.cancel();
		return response.ok ? undefined : `HTTP status ${response.status}`;
	} catch (e) {
		const error = /** @type {Error & { cause?: NodeJS.ErrnoException }} */ (e);
		// Some fetch failures (`bad port`) have no code, and the cause is only in the text.
		return `error code ${error.cause?.code ?? error.cause?.message ?? error.name}`;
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
	 * A probe cut off by what was left of timeout says nothing about the container and keeps the earlier answer in place.
	 *
	 * @param {string} failed
	 * @param {number} at
	 * @param {number} limit
	 */
	const note = (failed, at, limit) => {
		// The abort timer may fire milliseconds before the limit.
		const cut = limit < PROBE_MS && Date.now() - at >= limit - 5;
		if (last === '' || !cut) last = failed;
	};
	for (;;) {
		const limit = Math.max(1, Math.min(PROBE_MS, deadline - Date.now()));
		// The port on the machine is asked for inside the loop: for a container that has already crashed `docker port`
		// fails, and the state check below names the cause.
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
			throw new Error(`the container stopped before it was ready, exit code ${code}`);
		}
		const rest = deadline - Date.now();
		await sleep(Math.max(0, Math.min(PAUSE_MS, rest)));
		// Decided by the time left before the pause: the timer may fire a millisecond early, and then one probe too many
		// would follow the last pause.
		if (rest <= PAUSE_MS) {
			throw new Error(`the container is not ready after ${inputs.timeout} s; last probe: ${last}`);
		}
	}
}

/**
 * Asynchronous, unlike the other calls: a job cancellation reaches node alone as a signal, and an orphaned
 * `docker run` would finish pulling the image and create the container after the cleanup.
 *
 * @param {string[]} args
 * @returns {Promise<string | number | undefined>} undefined: started, otherwise exit code, signal or error code
 */
function dockerRun(args) {
	return new Promise((resolve) => {
		/** @type {number | undefined} */
		let cancelled;
		/** @param {NodeJS.Signals} signal */
		const cancel = (signal) => {
			cancelled = signal === 'SIGINT' ? 130 : 143;
			// A create the daemon accepted survives the CLI: by this mark post waits for the container and removes it.
			appendFileSync(String(process.env.GITHUB_STATE), 'cancelled=1\n');
			// SIGKILL: the runner gives only seconds.
			child.kill('SIGKILL');
		};
		/** @param {string | number | undefined} failed */
		const finish = (failed) => {
			// From here a signal must kill by default: a handler would wait for the synchronous probe to end.
			process.off('SIGINT', cancel);
			process.off('SIGTERM', cancel);
			if (cancelled !== undefined) process.exit(cancelled);
			resolve(failed);
		};
		process.on('SIGINT', cancel);
		process.on('SIGTERM', cancel);
		// stdout is only the container id; stderr goes to the step log: the image pull and the failure cause are there.
		const child = spawn('docker', args, { stdio: ['ignore', 'ignore', 'inherit'] });
		child.on('error', (e) => finish(/** @type {NodeJS.ErrnoException} */ (e).code));
		child.on('exit', (status, signal) =>
			finish(status === 0 ? undefined : (status ?? signal ?? undefined)),
		);
	});
}

/** @param {string} name */
function printLogs(name) {
	// A log line such as `::error::` must not become a runner command.
	const token = randomBytes(16).toString('hex');
	process.stdout.write(`::stop-commands::${token}\n`);
	// Both streams of the container go to stdout: otherwise stderr would come out outside the block.
	docker(['logs', '--tail', '200', name], { timeout: 30_000, stdio: ['ignore', 1, 1] });
	process.stdout.write(`\n::${token}::\n`);
}

async function main() {
	const inputs = readInputs(process.env);
	const network = findNetwork();
	const name = `stack-sidecar-${randomBytes(6).toString('hex')}`;
	const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_JOB, GITHUB_STATE, GITHUB_OUTPUT } = process.env;
	// The name comes before `docker run`: post removes the container by it, also after a cancel during the start.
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
		if (failed !== undefined) throw new Error(`docker run failed with code ${failed}`);
		const { host, port, seconds } = await waitReady(name, network, inputs);
		appendFileSync(String(GITHUB_OUTPUT), `host=${host}\nport=${port}\n`);
		console.log(
			`sidecar: ${name} (${inputs.image}) ready in ${seconds.toFixed(1)} s: ${host}:${port}`,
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
	// Only message: in process launch errors the other fields hold the arguments, env values included.
	console.log(annotation('error', e instanceof Error ? e.message : String(e)));
	process.exitCode = 1;
}
