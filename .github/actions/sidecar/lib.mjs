// @ts-check
// Input parsing, the network of the runner and docker calls. No dependencies: the action runs without an install.
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * @typedef {object} Inputs
 * @property {string} image
 * @property {number} port
 * @property {string[]} env
 * @property {string[]} options
 * @property {string[]} args
 * @property {string} healthCmd
 * @property {string} healthUrl
 * @property {number} timeout
 */

/**
 * Words as in sh, but with no expansion: `$` stays itself.
 *
 * @param {string} input name of the input for the error text
 * @param {string} text
 * @returns {string[]}
 */
export function splitWords(input, text) {
	const unbalanced = () => new Error(`${input}: unclosed quote or a trailing \\`);
	/** @type {string[]} */
	const words = [];
	let word = '';
	// Empty quotes are a word too, so the start of a word is tracked apart from its text.
	let started = false;
	let quote = '';
	for (let i = 0; i < text.length; i++) {
		const c = text.charAt(i);
		if (quote === "'") {
			if (c === "'") quote = '';
			else word += c;
		} else if (c === '\\') {
			i++;
			if (i === text.length) throw unbalanced();
			const next = text.charAt(i);
			if (next === '\n') continue;
			// In double quotes sh removes `\` only before these characters.
			if (quote === '"' && !'"\\$`'.includes(next)) word += '\\';
			word += next;
			started = true;
		} else if (quote === '"') {
			if (c === '"') quote = '';
			else word += c;
		} else if (c === '"' || c === "'") {
			quote = c;
			started = true;
		} else if (' \t\r\n'.includes(c)) {
			if (started) words.push(word);
			word = '';
			started = false;
		} else {
			word += c;
			started = true;
		}
	}
	if (quote !== '') throw unbalanced();
	if (started) words.push(word);
	return words;
}

/**
 * `NAME=value` lines; the value is taken verbatim.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function parseEnv(text) {
	return text.split('\n').flatMap((raw, i) => {
		const line = raw.replace(/\r$/, '').trimStart();
		if (line === '') return [];
		// The line itself is not in the error: it may hold a password.
		if (!/^[^=\s]+=/.test(line)) throw new Error(`env, line ${i + 1}: expected NAME=value`);
		return [line];
	});
}

/**
 * @param {string} text
 * @param {number} max
 */
const whole = (text, max) => {
	const n = Number(text);
	return /^\d+$/.test(text) && n >= 1 && n <= max ? n : undefined;
};

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {Inputs}
 */
export function readInputs(env) {
	/** @param {string} name */
	const raw = (name) => env[`INPUT_${name.toUpperCase()}`] ?? '';
	/** @param {string} name */
	const get = (name) => raw(name).trim();

	const image = get('image');
	if (image === '' || /\s/.test(image) || image.startsWith('-')) {
		throw new Error(`image: expected an image name, got "${image}"`);
	}
	const port = whole(get('port'), 65_535);
	if (port === undefined) {
		throw new Error(`port: expected an integer from 1 to 65535, got "${get('port')}"`);
	}
	const timeout = whole(get('timeout'), Number.MAX_SAFE_INTEGER);
	if (timeout === undefined) {
		throw new Error(
			`timeout: expected an integer number of seconds from 1, got "${get('timeout')}"`,
		);
	}
	const healthCmd = get('health-cmd');
	const healthUrl = get('health-url');
	if ((healthCmd === '') === (healthUrl === '')) {
		throw new Error('exactly one of health-cmd and health-url is needed');
	}
	if (healthUrl !== '' && !healthUrl.startsWith('/')) {
		throw new Error(`health-url: expected a path that starts with /, got "${healthUrl}"`);
	}
	const vars = parseEnv(raw('env'));
	const options = splitWords('options', raw('options'));
	// These flags would lose the name that cleanup goes by, the network of the runner or the log of a crashed container.
	const own = options.map((w) => /^--(?:name|network|net|rm)(?==|$)/.exec(w)?.[0]).find(Boolean);
	if (own !== undefined) throw new Error(`options: ${own} is set by the action itself, remove it`);
	const args = splitWords('args', raw('args'));
	return { image, port, env: vars, options, args, healthCmd, healthUrl, timeout };
}

/**
 * Id of the container the process runs in. Only the /etc/hostname mount point is looked at: on the machine itself
 * mountinfo has containers/<id> paths too, but those of other containers.
 *
 * @param {string} mountinfo
 * @returns {string | undefined}
 */
export function containerId(mountinfo) {
	for (const line of mountinfo.split('\n')) {
		const [, , , root, point] = line.split(' ');
		if (point !== '/etc/hostname') continue;
		return /\/containers\/([0-9a-f]{64})\/hostname$/.exec(root ?? '')?.[1];
	}
	return undefined;
}

/**
 * What to ask docker about the runner itself by: the id from mountinfo, or without one the host name.
 *
 * @param {string} mountinfo
 * @param {string} hostname
 */
export function selfId(mountinfo, hostname) {
	return containerId(mountinfo) ?? hostname;
}

/**
 * The network where the runner sees the sidecar by name; undefined: the runner is on the machine or on `host` network.
 *
 * @param {Record<string, unknown>} networks
 * @returns {string | undefined}
 */
export function runnerNetwork(networks) {
	if (Object.hasOwn(networks, 'host')) return undefined;
	const own = Object.keys(networks).find((name) => name !== 'bridge');
	if (own === undefined) {
		throw new Error(
			'the runner is on the bridge network, where container names do not resolve: give it a network of its own',
		);
	}
	return own;
}

/**
 * A runner command with a message: without escaping, a newline cuts the message off.
 *
 * @param {'error' | 'warning'} kind
 * @param {string} text
 */
export function annotation(kind, text) {
	const escaped = text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
	return `::${kind}::sidecar: ${escaped}`;
}

/**
 * @param {string[]} args
 * @param {{ timeout?: number, stdio?: import('node:child_process').StdioOptions }} [opts]
 */
export function docker(args, opts = {}) {
	return spawnSync('docker', args, {
		encoding: 'utf8',
		killSignal: 'SIGKILL',
		maxBuffer: 16 * 1024 * 1024,
		...opts,
	});
}

/**
 * How the call ended: the exit code and the tail of the output, or else the launch error code or the signal.
 *
 * @param {ReturnType<typeof docker>} run
 */
export function outcome(run) {
	const error = /** @type {NodeJS.ErrnoException | undefined} */ (run.error);
	if (run.status === null) return `error code ${error?.code ?? run.signal}`;
	const output = `${run.stdout}${run.stderr}`.trim().slice(-500);
	return output === '' ? `exit code ${run.status}` : `exit code ${run.status}, output: ${output}`;
}

/**
 * `--volumes`, or the anonymous volume of the image stays. A failure does not fail the job: cleanup must not redden it.
 *
 * @param {string} name
 * @param {number} [waitMs] how long to wait for a container not there yet: after a cancel the daemon creates it late
 */
export async function removeContainer(name, waitMs = 0) {
	const deadline = Date.now() + waitMs;
	for (;;) {
		const run = docker(['rm', '--force', '--volumes', name], { timeout: 60_000 });
		// `rm --force` of a missing container ends with code 0; it names a removed one in stdout.
		if (run.status === 0 && run.stdout.trim() !== '') {
			console.log(`sidecar: container ${name} removed`);
			return;
		}
		const rest = deadline - Date.now();
		if (rest <= 0) {
			if (run.status !== 0) {
				console.log(
					annotation(
						'warning',
						`container ${name} not removed: ${outcome(run)}; find it: docker ps --all --filter label=stack.sidecar`,
					),
				);
			} else if (waitMs > 0) console.log(`sidecar: container ${name} has not shown up`);
			else console.log(`sidecar: container ${name} is already gone`);
			return;
		}
		await sleep(Math.min(1000, rest));
	}
}
