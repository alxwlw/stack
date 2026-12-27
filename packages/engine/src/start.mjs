// The node side of a canon command: Node cannot run the engine's TypeScript from node_modules, so under node
// this hands the same entry over to Bun, and under Bun it runs the command. Only `node:` modules here.
import { spawn } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { constants } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';

const FORWARDED = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP']);

/**
 * A proto node shim pins its version into everything it starts: PROTO_NODE_VERSION, and that node's directories
 * in front of PATH. Both outrank `.prototools`, so a command that raises the pin would keep installing and running
 * the old node. A PROTO_NODE_VERSION set by hand looks the same and is dropped too.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string} execPath the running node, symlinks resolved
 * @returns {NodeJS.ProcessEnv} `env` without what the shim added; `env` itself when there was no such shim
 */
export function bunEnv(env, execPath) {
	const { PROTO_NODE_VERSION: version, ...rest } = env;
	if (env['PROTO_SHIM_NAME'] !== 'node' || version === undefined) return env;

	const bin = dirname(execPath);
	const path = env['PATH']?.split(delimiter) ?? [];
	// The shim can leave PROTO_SHIM_NAME to a process that then runs another node: its directory is not the shim's.
	const at =
		basename(dirname(bin)) === version ? path.findIndex((entry) => isSameDir(entry, bin)) : -1;
	const added = path[at];
	if (added !== undefined) {
		// proto puts the shared globals right behind the version, unless PATH already has them.
		const globals = join(dirname(dirname(added)), 'globals', 'bin');
		path.splice(at, path[at + 1] === globals ? 2 : 1);
		rest['PATH'] = path.join(delimiter);
	}
	return rest;
}

/**
 * @param {string} entry a PATH entry, possibly missing or behind a symlink
 * @param {string} dir a resolved directory
 */
function isSameDir(entry, dir) {
	try {
		return realpathSync(entry) === dir;
	} catch {
		return false;
	}
}

/**
 * Under Bun calls `run`; under node starts Bun with the same entry and ends as it ends.
 *
 * @param {() => string} name the command, for the line that says why Bun did not start; read only then
 * @param {() => Promise<unknown>} run
 */
export async function underBun(name, run) {
	if (process.versions.bun) {
		await run();
		return;
	}

	/** @type {import('node:child_process').ChildProcess | undefined} */
	let child;
	/** @param {NodeJS.Signals} signal */
	const forward = (signal) => void child?.kill(signal);
	// Listening before the spawn: a signal in between would otherwise end this process and orphan the child.
	for (const signal of FORWARDED) process.on(signal, forward);

	try {
		/** @type {{ code: number | null, signal: NodeJS.Signals | null }} */
		const end = await new Promise((resolve, reject) => {
			const env = bunEnv(process.env, process.execPath);
			child = spawn('bun', process.argv.slice(1), { stdio: 'inherit', env });
			child.on('error', reject);
			child.on('exit', (code, signal) => resolve({ code, signal }));
		});
		for (const signal of FORWARDED) process.off(signal, forward);
		if (end.signal) {
			// The fallback code stands if the signal does not end this process (node ignores SIGPIPE).
			process.exitCode = 128 + constants.signals[end.signal];
			process.kill(process.pid, end.signal);
		} else {
			process.exitCode = end.code ?? 2;
		}
	} catch (error) {
		const { code } = /** @type {NodeJS.ErrnoException} */ (error);
		process.stderr.write(
			code === 'ENOENT'
				? `${name()} needs Bun on PATH, and it is not there. Install it: https://bun.sh/docs/installation\n`
				: `${name()} could not start Bun: ${code}\n`,
		);
		process.exitCode = 2;
	}
}

/**
 * @param {URL} packageRoot the root of the canon package: the directory with `canon/` and `package.json`
 */
export async function start(packageRoot) {
	await underBun(
		() => {
			/** @type {{ command: string }} */
			const { command } = JSON.parse(
				readFileSync(new URL('canon/settings.json', packageRoot), 'utf8'),
			);
			return command;
		},
		async () => (await import('./main.ts')).main(packageRoot),
	);
}
