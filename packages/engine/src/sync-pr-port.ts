import { spawnSync } from 'node:child_process';

import type { Print } from './output.ts';
import { type RunProcess, withoutGhToken } from './sync-pr.ts';

// The production adapter of the run port: stdio is inherited, output goes to the job log. The child's environment
// is the one from the parameter without GH_TOKEN (only gh needs it: the install and the hook do not get it,
// dependency scripts read the environment), with the call's env on top. Lines about a failed start go to the print
// port.
export function runProcess(env: NodeJS.ProcessEnv, print: Print): RunProcess {
	return (cmd, args, opts) => {
		const r = spawnSync(cmd, [...args], {
			cwd: opts.cwd,
			stdio: 'inherit',
			env: { ...withoutGhToken(env), ...opts.env },
		});
		if (r.error) {
			print('err', `sync-pr: ${cmd}: ${r.error.message}`);
			return 127;
		}
		if (r.signal) {
			print('err', `sync-pr: ${cmd} killed by ${r.signal}`);
			return 1;
		}
		return r.status ?? 1;
	};
}
