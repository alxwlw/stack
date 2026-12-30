import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { fakeBin, repoDir, ROOT } from '../packages/engine/src/testkit.ts';
import { runStep, type WorkflowStep } from '../packages/engine/src/testkit-step.ts';

test.each<[string, WorkflowStep, string[]]>([
	['without shell:', { run: 'echo hi' }, ['-e', '-c', 'echo hi']],
	[
		'shell: bash',
		{ run: 'echo hi', shell: 'bash' },
		['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', 'echo hi'],
	],
])('bash arguments, step %s', (_name, step, args) => {
	const r = runStep(step, { env: fakeBin({ bash: String.raw`printf '%s\n' "$@"` }).env });
	expect(r.stdout).toBe(args.map((a) => `${a}\n`).join(''));
});

test.each<[string, WorkflowStep, number]>([
	['without shell: an error in the middle of a pipeline is not seen', { run: 'false | true' }, 0],
	['with shell: bash the pipeline fails', { run: 'false | true', shell: 'bash' }, 1],
])('real bash: %s', (_name, step, status) => {
	expect(runStep(step, { env: { PATH: process.env.PATH ?? '' } }).status).toBe(status);
});

test.each<[string, WorkflowStep | undefined]>([
	['there is no step', undefined],
	['the step has no run', {}],
])('%s is a "no run" error', (_name, step) => {
	expect(() => runStep(step, { env: {} })).toThrow('it has no run');
});

test.each(['sh', 'python'])('shell: %s is an error that names the shell value', (shell) => {
	expect(() => runStep({ run: 'true', shell }, { env: {} })).toThrow(`shell: ${shell}`);
});

test('the step environment is exactly the passed one, the directory is the passed cwd', () => {
	const cwd = repoDir({});
	process.env.STEP_PROBE_OWN = 'from the test process';
	try {
		const r = runStep(
			{ run: 'echo "${STEP_PROBE_OWN-none} ${STEP_PROBE_GIVEN-none}"; pwd -P' },
			{ env: { PATH: process.env.PATH ?? '', STEP_PROBE_GIVEN: 'given' }, cwd },
		);
		expect(r.stdout).toBe(`none given\n${realpathSync(cwd)}\n`);
	} finally {
		delete process.env.STEP_PROBE_OWN;
	}
});

type Defaults = { defaults?: { run?: { shell?: string } } };

test('workflows set no defaults.run.shell: runStep looks only at the shell: of a step', () => {
	const dir = join(ROOT, '.github', 'workflows');
	const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
	expect(files.length).toBeGreaterThan(0);
	for (const file of files) {
		const wf = parseYaml(readFileSync(join(dir, file), 'utf8')) as Defaults & {
			jobs?: Record<string, Defaults>;
		};
		const shells = [wf, ...Object.values(wf.jobs ?? {})]
			.map((d) => d.defaults?.run?.shell)
			.filter((s) => s !== undefined);
		expect({ file, shells }).toStrictEqual({ file, shells: [] });
	}
});

test('a run: step in a composite action always names shell', () => {
	const files = [
		...new Bun.Glob('.github/actions/*/action.{yml,yaml}').scanSync({ cwd: ROOT }),
	].sort();
	expect(files.length).toBeGreaterThan(0);
	let runSteps = 0;
	const offenders: string[] = [];
	for (const file of files) {
		const action = parseYaml(readFileSync(join(ROOT, file), 'utf8')) as {
			runs?: { steps?: { name?: string; run?: string; shell?: string }[] };
		};
		(action.runs?.steps ?? []).forEach((step, i) => {
			if (step.run === undefined) return;
			runSteps += 1;
			if (step.shell === undefined) offenders.push(`${file}: ${step.name ?? String(i)}`);
		});
	}
	expect(offenders).toStrictEqual([]);
	expect(runSteps).toBeGreaterThan(0);
});
