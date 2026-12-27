// Preload of `bun test` (bunfig.toml): one root of temporary directories per run. TMPDIR points at it, so everything
// the tests put into tmpdir() disappears together with the root — they do not have to clean up after themselves.
// A watcher removes the root, not process.on('exit') and not afterAll: `bun test` sends no 'exit', and afterAll from a
// preload does not run after a failure under --bail, and under --rerun-each it runs before the last load of a file —
// mkdtemp at the top level of a module then fails with ENOENT.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PREFIX = 'stack-test-';
// The cleanup removes only what mkdtemp could have created: the prefix and six characters.
const ROOT_NAME = /^stack-test-[A-Za-z0-9]{6}$/;
// A live run does not last a day: an older root is left from a run whose watcher was killed too.
const STALE_MS = 24 * 60 * 60 * 1000;

// Directly in tmpdir(), without a common parent: on a machine with one /tmp for everyone it would belong to the first user.
const parent = tmpdir();
const root = mkdtempSync(join(parent, PREFIX));
process.env.TMPDIR = root;

// The watcher is an sh that waits for the end of the pipe on fd 3 and removes the root: the pipe stays open while the
// process lives. Under --isolate and --parallel bun runs the preload for every file and after the file kills by pid the
// descendants it tracks, so the outer sh leaves a background subshell to wait and exits at once, and the preload waits
// for that exit: otherwise a short file ends before the subshell has started, and bun kills the watcher that has not
// detached yet. The pipe is not on stdin: bun closes the stdin of a process when it exits, and the root would vanish in
// the middle of the run. Its own session (detached: without the setsid binary, which macOS lacks): a runner that kills
// the group after exit or gets Ctrl-C does not touch the watcher. It inherits stdout, so a reader of the process's pipe
// sees the end of the stream only after the cleanup (except under --parallel: there it is the pipe of the worker process).
const watcher = spawn('sh', ['-c', '(cat <&3 >/dev/null && rm -rf "$0") &', root], {
	detached: true,
	stdio: ['ignore', 'inherit', 'inherit', 'pipe'],
});
await once(watcher, 'exit');

let names: string[] = [];
try {
	names = readdirSync(parent);
} catch {
	// tmpdir() without read permission: there is nothing to clean up, and it does not hurt the run.
}
for (const name of names) {
	const path = join(parent, name);
	if (!ROOT_NAME.test(name) || path === root) continue;
	try {
		if (Date.now() - lstatSync(path).mtimeMs > STALE_MS)
			rmSync(path, { recursive: true, force: true });
	} catch {
		// A foreign directory, a directory without permissions or one a neighbouring run has removed: cleanup is no reason to fail the tests.
	}
}
