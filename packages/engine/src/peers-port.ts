import { spawnSync } from 'node:child_process';

import type { PeersReader } from './peers.ts';
import { withoutGhToken } from './sync-pr.ts';

// The production adapter of the pnpm port for the peers group: output is captured, peersOutcome parses it. The check
// runs on the lock file, without an install; pnpm needs no GH_TOKEN, as the install in sync-pr does not. The child's
// environment is the one from the parameter without GH_TOKEN.
export function pnpmPeers(env: NodeJS.ProcessEnv): PeersReader {
	return (cwd) => {
		const r = spawnSync('pnpm', ['peers', 'check', '--lockfile-only', '--json'], {
			cwd,
			encoding: 'utf8',
			maxBuffer: 1 << 30,
			env: withoutGhToken(env),
		});
		if (r.error) return { error: r.error.message };
		return { status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr };
	};
}
