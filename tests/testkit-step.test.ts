import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { fakeBin, repoDir, ROOT } from '../packages/engine/src/testkit.ts';
import { runStep, type WorkflowStep } from '../packages/engine/src/testkit-step.ts';

test.each<[string, WorkflowStep, string[]]>([
	['без shell:', { run: 'echo hi' }, ['-e', '-c', 'echo hi']],
	[
		'shell: bash',
		{ run: 'echo hi', shell: 'bash' },
		['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', 'echo hi'],
	],
])('аргументы bash, шаг %s', (_name, step, args) => {
	const r = runStep(step, { env: fakeBin({ bash: String.raw`printf '%s\n' "$@"` }).env });
	expect(r.stdout).toBe(args.map((a) => `${a}\n`).join(''));
});

test.each<[string, WorkflowStep, number]>([
	['без shell: ошибка в середине конвейера не видна', { run: 'false | true' }, 0],
	['с shell: bash конвейер падает', { run: 'false | true', shell: 'bash' }, 1],
])('настоящий bash: %s', (_name, step, status) => {
	expect(runStep(step, { env: { PATH: process.env.PATH ?? '' } }).status).toBe(status);
});

test.each<[string, WorkflowStep | undefined]>([
	['шага нет', undefined],
	['у шага нет run', {}],
])('%s — ошибка «нет run»', (_name, step) => {
	expect(() => runStep(step, { env: {} })).toThrow('it has no run');
});

test.each(['sh', 'python'])('shell: %s — ошибка называет значение shell', (shell) => {
	expect(() => runStep({ run: 'true', shell }, { env: {} })).toThrow(`shell: ${shell}`);
});

test('окружение шага — ровно переданное, каталог — переданный cwd', () => {
	const cwd = repoDir({});
	process.env.STEP_PROBE_OWN = 'из процесса теста';
	try {
		const r = runStep(
			{ run: 'echo "${STEP_PROBE_OWN-нет} ${STEP_PROBE_GIVEN-нет}"; pwd -P' },
			{ env: { PATH: process.env.PATH ?? '', STEP_PROBE_GIVEN: 'передана' }, cwd },
		);
		expect(r.stdout).toBe(`нет передана\n${realpathSync(cwd)}\n`);
	} finally {
		delete process.env.STEP_PROBE_OWN;
	}
});

type Defaults = { defaults?: { run?: { shell?: string } } };

test('workflow не задают defaults.run.shell: runStep смотрит только на shell: шага', () => {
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

test('шаг run: в composite action всегда называет shell', () => {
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
