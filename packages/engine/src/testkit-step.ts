import { spawnSync, type SpawnSyncReturns } from 'node:child_process';

// The fields of a workflow or composite action step that decide how it is run.
export type WorkflowStep = { run?: string; shell?: string };

// The `concurrency` of a workflow in which a new push to a pull request cancels the previous run and a push to a
// branch does not.
export const PR_CANCEL_CONCURRENCY = {
	group:
		"${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}",
	'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
};

// Runs the `run:` of a step with the flags of the runner: without `shell:` the runner calls `bash -e {0}`, with
// `shell: bash` it calls `bash --noprofile --norc -eo pipefail {0}`. One difference: the script goes through `-c`,
// not as a file. Only a workflow step can lack `shell:`: in a composite action GitHub requires it on every step
// with `run:` (kept by tests/testkit-step.test.ts in the repository of the engine).
// The environment is exactly `env`: a caller that needs process.env adds it itself.
export function runStep(
	step: WorkflowStep | undefined,
	opts: { env: NodeJS.ProcessEnv; cwd?: string },
): SpawnSyncReturns<string> {
	if (!step?.run)
		throw new Error('cannot run the step: it has no run (or the step itself was not found)');
	if (step.shell !== undefined && step.shell !== 'bash') {
		throw new Error(
			`runStep does not know shell: ${step.shell} - only bash or a step without shell:`,
		);
	}
	const flags = step.shell === 'bash' ? ['--noprofile', '--norc', '-e', '-o', 'pipefail'] : ['-e'];
	return spawnSync('bash', [...flags, '-c', step.run], {
		env: opts.env,
		cwd: opts.cwd,
		encoding: 'utf8',
	});
}
