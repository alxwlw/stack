// The node side of a canon command: Node cannot run the engine's TypeScript from node_modules, so under node
// this hands the same entry over to Bun, and under Bun it runs the command. Only `node:` modules here.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { constants } from 'node:os';

const FORWARDED = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP']);

/**
 * @param {URL} packageRoot the root of the canon package: the directory with `canon/` and `package.json`
 */
export async function start(packageRoot) {
	if (process.versions.bun) {
		await (await import('./main.ts')).main(packageRoot);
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
			child = spawn('bun', process.argv.slice(1), { stdio: 'inherit' });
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
		/** @type {{ command: string }} */
		const { command } = JSON.parse(
			readFileSync(new URL('canon/settings.json', packageRoot), 'utf8'),
		);
		const { code } = /** @type {NodeJS.ErrnoException} */ (error);
		process.stderr.write(
			code === 'ENOENT'
				? `${command} needs Bun on PATH, and it is not there. Install it: https://bun.sh/docs/installation\n`
				: `${command} could not start Bun: ${code}\n`,
		);
		process.exitCode = 2;
	}
}
