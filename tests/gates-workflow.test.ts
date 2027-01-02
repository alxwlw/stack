import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import {
	fakeBin,
	git,
	gitRepo,
	isolateGitConfig,
	protoBin,
	ROOT,
	shallowPrCheckout,
} from '../packages/engine/src/testkit.ts';
import { runStep, type WorkflowStep } from '../packages/engine/src/testkit-step.ts';

type Step = WorkflowStep & {
	id?: string;
	name?: string;
	uses?: string;
	with?: Record<string, unknown>;
	env?: Record<string, string>;
};
type Input = { type?: string; default?: unknown; description?: string };
type Gates = {
	on?: {
		workflow_call?: {
			inputs?: Record<string, Input>;
			secrets?: Record<string, { required?: boolean; description?: string }>;
		};
	};
	permissions?: unknown;
	concurrency?: unknown;
	jobs?: Record<
		string,
		{
			if?: string;
			'runs-on'?: string;
			'timeout-minutes'?: unknown;
			concurrency?: unknown;
			env?: Record<string, string>;
			steps?: Step[];
		}
	>;
};

const gates = (): Gates =>
	parseYaml(readFileSync(join(ROOT, '.github', 'workflows', 'gates.yml'), 'utf8')) as Gates;
const gatesStep = (id: string): Step | undefined =>
	gates().jobs?.gates?.steps?.find((s) => s.id === id);

test('gates.yml: inputs, secret and permissions are as in the contract', () => {
	const wf = gates();
	expect(Object.keys(wf.on ?? {})).toEqual(['workflow_call']);
	const inputs = wf.on?.workflow_call?.inputs ?? {};
	const contract = Object.entries(inputs).map(([name, spec]) => [
		name,
		Object.fromEntries(Object.entries(spec).filter(([key]) => key !== 'description')),
	]);
	expect(Object.fromEntries(contract)).toStrictEqual({
		absent: { type: 'string', default: '' },
		elsewhere: { type: 'string', default: '' },
		install: { type: 'boolean', default: true },
		concurrency: { type: 'string', default: '1' },
		'timeout-minutes': { type: 'number', default: 30 },
		registry: { type: 'string', default: '' },
	});
	for (const [name, spec] of Object.entries(inputs)) {
		expect({ name, described: (spec.description ?? '') !== '' }).toEqual({
			name,
			described: true,
		});
	}
	const secrets = wf.on?.workflow_call?.secrets ?? {};
	expect(Object.keys(secrets)).toEqual(['registry-token']);
	expect(secrets['registry-token']?.required).toBe(false);
	expect(wf.permissions).toStrictEqual({ contents: 'read' });
});

test('gates.yml: one job, no concurrency of its own, a draft is skipped', () => {
	const wf = gates();
	expect(Object.keys(wf.jobs ?? {})).toEqual(['gates']);
	const job = wf.jobs?.gates;
	expect(wf).not.toHaveProperty('concurrency');
	expect(job).not.toHaveProperty('concurrency');
	expect(job?.if).toBe('${{ !github.event.pull_request.draft }}');
	expect(job?.['runs-on']).toBe("${{ vars.RUNNER_LABEL || 'ubuntu-latest' }}");
	expect(job?.['timeout-minutes']).toBe('${{ inputs.timeout-minutes }}');
	expect(job?.env?.STACK_REGISTRY_TOKEN).toBe('${{ secrets.registry-token }}');
});

test('gates.yml: checkout → setup → set of tasks → run → report', () => {
	const steps = gates().jobs?.gates?.steps ?? [];
	expect(steps.map((s) => s.uses ?? s.id)).toEqual([
		'actions/checkout@v7',
		'alxwlw/keepcanon/.github/actions/setup@v1',
		'tasks',
		'run',
		'report',
	]);
	const [checkout, setup, tasks, run, report] = steps;
	expect(checkout).not.toHaveProperty('with');
	expect(setup?.with).toStrictEqual({
		install: '${{ inputs.install }}',
		registry: '${{ inputs.registry }}',
	});
	expect(tasks?.env).toStrictEqual({
		ABSENT: '${{ inputs.absent }}',
		ELSEWHERE: '${{ inputs.elsewhere }}',
		CONCURRENCY: '${{ inputs.concurrency }}',
	});
	expect(run?.env).toStrictEqual({
		TARGETS: '${{ steps.tasks.outputs.targets }}',
		MOON_CONCURRENCY: '${{ inputs.concurrency }}',
	});
	expect(report?.env).toStrictEqual({
		TARGETS: '${{ steps.tasks.outputs.targets }}',
		EXPECTED: '${{ steps.tasks.outputs.expected }}',
	});
	// The report is read only after a green run: the step has no if of its own.
	expect(report).not.toHaveProperty('if');
	for (const s of [tasks, run, report]) {
		expect(s?.shell).toBe('bash');
		expect(s?.run).not.toContain('${{');
	}
	// The names are visible in the UI: without name a step is labelled with the command from run.
	expect([tasks?.name, run?.name, report?.name]).toStrictEqual([
		'check the set of tasks',
		'run the tasks',
		'check the moon report',
	]);
});

// runInCI of a project's task (undefined — the option is absent) or the fields of a task, as `moon query tasks` gives them.
type RunInCI = boolean | 'skip' | undefined;
type MoonTask = {
	command?: string;
	script?: string;
	deps?: { target: string }[];
	options?: { runInCI?: RunInCI; os?: string[] };
};
type Projects = Record<string, Record<string, RunInCI | MoonTask>>;
const OWN_OS = process.platform === 'darwin' ? 'macos' : 'linux';
const FOREIGN_OS = 'windows';
const NOOP = { command: 'noop', options: {} };
const moonTask = (spec: RunInCI | MoonTask): MoonTask =>
	typeof spec === 'object' ? spec : { command: 'echo', options: { runInCI: spec } };
const ALL = { lint: true, format: true, typecheck: true, test: true } as const;
const without = (...names: string[]): Record<string, RunInCI | MoonTask> =>
	Object.fromEntries(Object.entries(ALL).filter(([n]) => !names.includes(n)));

type Inputs = { absent?: string; elsewhere?: string; concurrency?: string };

// A bunfig.toml of the caller with a preload that fails: the steps must not execute it.
const writeFailingBunfig = (dir: string): void => {
	writeFileSync(join(dir, 'bunfig.toml'), 'preload = ["./boom.ts"]\n');
	writeFileSync(join(dir, 'boom.ts'), "throw new Error('preload of the caller');\n");
};

/** The tasks step with moon replaced: it gives `projects` in the shape of `moon query tasks` or fails. */
function runTasks(
	projects: Projects,
	inputs: Inputs = {},
	moon?: string,
	bunfig = false,
): { status: number | null; errors: string[]; output: string; summary: string; stderr: string } {
	const dir = mkdtempSync(join(tmpdir(), 'gates-tasks-'));
	const json = join(dir, 'tasks.json');
	writeFileSync(
		json,
		JSON.stringify({
			tasks: Object.fromEntries(
				Object.entries(projects).map(([project, tasks]) => [
					project,
					Object.fromEntries(Object.entries(tasks).map(([name, spec]) => [name, moonTask(spec)])),
				]),
			),
			options: {},
		}),
	);
	if (bunfig) writeFailingBunfig(dir);
	const bin = fakeBin({ moon: moon ?? `[ "$*" = "query tasks" ] || exit 64\ncat '${json}'` });
	const output = join(dir, 'output');
	const summary = join(dir, 'summary');
	writeFileSync(output, '');
	writeFileSync(summary, '');
	const res = runStep(gatesStep('tasks'), {
		cwd: dir,
		env: {
			...process.env,
			...bin.env,
			ABSENT: inputs.absent ?? '',
			ELSEWHERE: inputs.elsewhere ?? '',
			CONCURRENCY: inputs.concurrency ?? '1',
			GITHUB_OUTPUT: output,
			GITHUB_STEP_SUMMARY: summary,
		},
	});
	const result = {
		status: res.status,
		errors: res.stdout.split('\n').filter((l) => l.startsWith('::error::')),
		output: readFileSync(output, 'utf8'),
		summary: readFileSync(summary, 'utf8'),
		stderr: res.stderr,
	};
	rmSync(dir, { recursive: true, force: true });
	rmSync(bin.path, { recursive: true, force: true });
	return result;
}

const unknown = (input: string, name: string) =>
	`::error::gates: ${input}: unknown task "${name}"; expected one of lint, format, typecheck, test`;
const missing = (name: string) =>
	`::error::gates: no project has the task "${name}"; if that is intended, name it in absent`;
const skipped = (name: string) =>
	`::error::gates: the task "${name}" exists, but CI will not run it: every project has runInCI false or skip, or an options.os of another system; name it in absent or elsewhere`;
const concurrencyError = (value: string) =>
	`::error::gates: concurrency: expected an integer from 1, got "${value}"`;
const EVERY =
	'targets=:lint :format :typecheck :test\nexpected=a:lint a:format a:typecheck a:test\n';
const outputs = (targets: string, expected: string): string =>
	`targets=${targets}\nexpected=${expected}\n`;
const FOREIGN_NOOP = { command: 'noop', options: { os: [FOREIGN_OS] } };

type Ok = [string, Projects, Inputs, string];
const OK: Ok[] = [
	['all four in one project', { a: ALL }, {}, EVERY],
	[
		'tasks spread over projects, format in absent',
		{ a: { lint: true }, b: { test: true, typecheck: true } },
		{ absent: 'format' },
		outputs(':lint :typecheck :test', 'a:lint b:typecheck b:test'),
	],
	[
		'the input is split on spaces and line breaks',
		{ a: { lint: true, test: true } },
		{ absent: ' typecheck\n format ' },
		outputs(':lint :test', 'a:lint a:test'),
	],
	[
		'a repeated name inside an input is not an error',
		{ a: without('format') },
		{ absent: 'format format' },
		outputs(':lint :typecheck :test', 'a:lint a:typecheck a:test'),
	],
	[
		'absent and elsewhere together',
		{ a: without('typecheck') },
		{ absent: 'typecheck', elsewhere: 'test' },
		outputs(':lint :format', 'a:lint a:format'),
	],
	[
		'runInCI false in one project, true in another',
		{ a: { ...ALL, test: false }, b: { test: true } },
		{},
		outputs(':lint :format :typecheck :test', 'a:lint a:format a:typecheck b:test'),
	],
	[
		'runInCI false named in absent',
		{ a: { ...ALL, test: false } },
		{ absent: 'test' },
		outputs(':lint :format :typecheck', 'a:lint a:format a:typecheck'),
	],
	[
		'runInCI false named in elsewhere',
		{ a: { ...ALL, test: false } },
		{ elsewhere: 'test' },
		outputs(':lint :format :typecheck', 'a:lint a:format a:typecheck'),
	],
	['no runInCI option — the task runs', { a: { ...ALL, test: undefined } }, {}, EVERY],
	[
		'noop with deps — an aggregator',
		{ a: { ...ALL, test: { ...NOOP, deps: [{ target: 'a:u' }] } } },
		{},
		EVERY,
	],
	['noop with a script', { a: { ...ALL, test: { ...NOOP, script: 'noop && true' } } }, {}, EVERY],
	[
		'os of another system named in absent',
		{ a: { ...ALL, test: FOREIGN_NOOP } },
		{ absent: 'test' },
		outputs(':lint :format :typecheck', 'a:lint a:format a:typecheck'),
	],
	[
		'os of another system named in elsewhere',
		{ a: { ...ALL, test: FOREIGN_NOOP } },
		{ elsewhere: 'test' },
		outputs(':lint :format :typecheck', 'a:lint a:format a:typecheck'),
	],
	[
		'os of another system in one project, own in another',
		{
			a: { ...ALL, test: FOREIGN_NOOP },
			b: { test: { command: 'echo', options: { os: [OWN_OS] } } },
		},
		{},
		outputs(':lint :format :typecheck :test', 'a:lint a:format a:typecheck b:test'),
	],
	['a noop of another project does not enter expected', { a: ALL, b: { test: NOOP } }, {}, EVERY],
	[
		'a task in two projects — both in expected',
		{ a: ALL, b: { test: true } },
		{},
		outputs(':lint :format :typecheck :test', 'a:lint a:format a:typecheck a:test b:test'),
	],
	[
		'os as a list, own system not first',
		{ a: { ...ALL, test: { command: 'echo', options: { os: [FOREIGN_OS, OWN_OS] } } } },
		{},
		EVERY,
	],
	[
		'noop without deps named in absent',
		{ a: { ...ALL, test: NOOP } },
		{ absent: 'test' },
		outputs(':lint :format :typecheck', 'a:lint a:format a:typecheck'),
	],
];

test.each(OK)('tasks step: %s', (_name, projects, inputs, output) => {
	const r = runTasks(projects, inputs);
	expect({ status: r.status, errors: r.errors, output: r.output }).toStrictEqual({
		status: 0,
		errors: [],
		output,
	});
});

type Red = [string, Projects, Inputs, string[]];
const RED: Red[] = [
	[
		'os of another system on the only task',
		{ a: { ...ALL, test: FOREIGN_NOOP } },
		{},
		[skipped('test')],
	],
	[
		'os of another system, though moon shows the command',
		{ a: { ...ALL, test: { command: 'echo', options: { os: [FOREIGN_OS] } } } },
		{},
		[skipped('test')],
	],
	['the task is missing', { a: without('test') }, {}, [missing('test')]],
	['runInCI false', { a: { ...ALL, test: false } }, {}, [skipped('test')]],
	['noop without script and deps', { a: { ...ALL, test: NOOP } }, {}, [missing('test')]],
	[
		'noop with os of this system',
		{ a: { ...ALL, test: { command: 'noop', options: { os: [OWN_OS] } } } },
		{},
		[missing('test')],
	],
	['runInCI skip', { a: { ...ALL, test: 'skip' } }, {}, [skipped('test')]],
	[
		'absent names a task that runs',
		{ a: ALL },
		{ absent: 'test' },
		['::error::gates: "test" is named in absent, but the task exists; remove it from the input'],
	],
	[
		'elsewhere names a task that does not exist',
		{ a: without('test') },
		{ elsewhere: 'test' },
		['::error::gates: "test" is named in elsewhere, but no project has the task'],
	],
	['an unknown name in absent', { a: ALL }, { absent: 'build' }, [unknown('absent', 'build')]],
	[
		'an unknown name in elsewhere',
		{ a: ALL },
		{ elsewhere: 'Lint' },
		[unknown('elsewhere', 'Lint')],
	],
	[
		'a name in both inputs',
		{ a: ALL },
		{ absent: 'test', elsewhere: 'test' },
		['::error::gates: "test" is named in both absent and elsewhere'],
	],
	[
		'no targets left',
		{ a: ALL },
		{ elsewhere: 'lint format typecheck test' },
		['::error::gates: nothing to run: all four tasks are named in absent or elsewhere'],
	],
	[
		'no projects with tasks',
		{},
		{},
		[missing('lint'), missing('format'), missing('typecheck'), missing('test')],
	],
	...['0', '', 'four', '1.5'].map((value): Red => [
		`concurrency "${value}"`,
		{ a: ALL },
		{ concurrency: value },
		[concurrencyError(value)],
	]),
	[
		'all problems in one run',
		{ a: without('test') },
		{ absent: 'build', concurrency: '0' },
		[unknown('absent', 'build'), missing('test'), concurrencyError('0')],
	],
];

test.each(RED)('tasks step turns red: %s', (_name, projects, inputs, errors) => {
	const r = runTasks(projects, inputs);
	expect({
		status: r.status,
		errors: r.errors,
		output: r.output,
		summary: r.summary,
	}).toStrictEqual({ status: 1, errors, output: '', summary: '' });
});

test('tasks step: moon failed — the step fails with its message', () => {
	const r = runTasks({}, {}, 'echo boom >&2\nexit 1');
	expect(r.status).not.toBe(0);
	expect(r.stderr).toContain('boom');
	expect(r.output).toBe('');
	expect(r.errors).toEqual([]);
});

test('tasks step: the preload from the bunfig.toml of the caller is not executed', () => {
	const r = runTasks({ a: ALL }, {}, undefined, true);
	expect({ status: r.status, output: r.output }).toStrictEqual({ status: 0, output: EVERY });
});

test('tasks step: the summary names the run, absent and elsewhere tasks', () => {
	const full = runTasks({ a: without('format') }, { absent: 'format', elsewhere: 'test' });
	expect(full.summary.split('\n').filter((l) => l.startsWith('- '))).toEqual([
		'- run: lint, typecheck',
		'- not in CI (absent): format',
		'- run in another job (elsewhere): test',
	]);
	const empty = runTasks({ a: ALL });
	expect(empty.summary.split('\n').filter((l) => l.startsWith('- '))).toEqual([
		'- run: lint, format, typecheck, test',
	]);
});

type Action = [target: string, status: string];

/** The report step in a directory with the report `report`; null — there is no report. */
function runReport(
	targets: string,
	expected: string,
	report: string | null,
	bunfig = false,
): { status: number | null; errors: string[] } {
	const dir = mkdtempSync(join(tmpdir(), 'gates-report-'));
	if (report !== null) {
		mkdirSync(join(dir, '.moon', 'cache'), { recursive: true });
		writeFileSync(join(dir, '.moon', 'cache', 'runReport.json'), report);
	}
	if (bunfig) writeFailingBunfig(dir);
	const res = runStep(gatesStep('report'), {
		cwd: dir,
		env: { ...process.env, TARGETS: targets, EXPECTED: expected },
	});
	// The step prints the report path from its cwd — the directory without symlinks.
	const cwd = realpathSync(dir);
	rmSync(dir, { recursive: true, force: true });
	return {
		status: res.status,
		errors: res.stdout
			.split('\n')
			.filter((l) => l.startsWith('::error::'))
			.map((l) => l.replace(`(${cwd}/`, '(<cwd>/')),
	};
}

// A report in moon's shape: besides tasks it holds actions without a target.
const reportOf = (actions: Action[]): string =>
	JSON.stringify({
		actions: [
			{ node: { action: 'sync-workspace' }, status: 'passed' },
			...actions.map(([target, status]) => ({
				node: { action: 'run-task', params: { target } },
				status,
			})),
		],
	});
const notRun = (name: string) =>
	`::error::gates: the task "${name}" ran in no project: moon skipped it (checks); remove the condition, or name it in elsewhere if another job runs it`;
const hidden = (target: string) =>
	`::error::gates: "${target}" failed, and allowFailure hid it; remove the option`;
const NO_REPORT =
	'::error::gates: no moon report (<cwd>/.moon/cache/runReport.json): what ran is unknown';

type Report = [string, string, string, string | null, string[]];
const REPORTS: Report[] = [
	['passed', ':test', 'a:test', reportOf([['a:test', 'passed']]), []],
	['cached', ':test', 'a:test', reportOf([['a:test', 'cached']]), []],
	[
		'skipped in one project, done in another',
		':test',
		'a:test b:test',
		reportOf([
			['a:test', 'skipped'],
			['b:test', 'passed'],
		]),
		[],
	],
	[
		'a passed task outside EXPECTED does not count for the target',
		':test',
		'a:test',
		reportOf([
			['a:test', 'skipped'],
			['b:test', 'passed'],
		]),
		[notRun('test')],
	],
	[
		'skipped in all projects',
		':test',
		'a:test',
		reportOf([['a:test', 'skipped']]),
		[notRun('test')],
	],
	['target has no action', ':lint', 'a:lint', reportOf([['a:test', 'passed']]), [notRun('lint')]],
	[
		'one of two targets is skipped',
		':lint :test',
		'a:lint a:test',
		reportOf([
			['a:lint', 'passed'],
			['a:test', 'skipped'],
		]),
		[notRun('test')],
	],
	['a failed target', ':test', 'a:test', reportOf([['a:test', 'failed']]), [hidden('a:test')]],
	[
		'a failed task outside EXPECTED',
		':test',
		'a:test',
		reportOf([
			['a:test', 'passed'],
			['b:test', 'failed'],
		]),
		[hidden('b:test')],
	],
	[
		'a failed task from deps and a skipped target at once',
		':test',
		'a:test',
		reportOf([
			['a:build', 'failed'],
			['a:test', 'skipped'],
		]),
		[notRun('test'), hidden('a:build')],
	],
	['no report', ':test', 'a:test', null, [NO_REPORT]],
	['the report is not JSON', ':test', 'a:test', 'not json', [NO_REPORT]],
];

test.each(REPORTS)('report step: %s', (_name, targets, expected, report, errors) => {
	expect(runReport(targets, expected, report)).toStrictEqual({
		status: errors.length === 0 ? 0 : 1,
		errors,
	});
});

test('report step: the preload from the bunfig.toml of the caller is not executed', () => {
	const report = reportOf([['a:test', 'passed']]);
	expect(runReport(':test', 'a:test', report, true)).toStrictEqual({ status: 0, errors: [] });
});

describe('on the real moon', () => {
	let restore: () => void;
	const temp: string[] = [];
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => {
		restore();
		for (const d of temp) rmSync(d, { recursive: true, force: true });
	});

	const tempDir = (prefix: string): string => {
		const d = mkdtempSync(join(tmpdir(), prefix));
		temp.push(d);
		return d;
	};
	// A repository with the moon pin from the root of this repository: project `a` and, if `b` is given, a second one.
	const moonRepo = (moonYml: string, b?: string): { dir: string; remote: string } => {
		const pin = readFileSync(join(ROOT, '.prototools'), 'utf8')
			.split('\n')
			.find((l) => l.startsWith('moon ='));
		expect(pin).toBeDefined();
		const repo = gitRepo({
			'.prototools': `${pin}\n`,
			'.gitignore': '.moon/cache\n',
			'.moon/workspace.yml': `projects:\n  a: 'a'\n${b === undefined ? '' : "  b: 'b'\n"}vcs:\n  defaultBranch: main\n`,
			'a/moon.yml': moonYml,
			...(b === undefined ? {} : { 'b/moon.yml': b }),
		});
		temp.push(repo.dir, repo.remote);
		return repo;
	};
	// The environment of a PR job: the CI and MOON_* environment of the test run is removed from it.
	const prEnv = (): NodeJS.ProcessEnv => ({
		...Object.fromEntries(
			Object.entries(process.env).filter(([k]) => !/^(CI|GITHUB_\w+|RUNNER_\w+|MOON_\w+)$/.test(k)),
		),
		CI: 'true',
		GITHUB_ACTIONS: 'true',
		GITHUB_EVENT_NAME: 'pull_request',
		GITHUB_BASE_REF: 'main',
		GITHUB_REF: 'refs/pull/1/merge',
		PATH: `${dirname(protoBin('moon'))}:${process.env.PATH}`,
	});
	// The tasks → run → report steps one after another, as in the job: the next one gets the targets of the first.
	const gatesRun = (cwd: string) => {
		const env = prEnv();
		const output = join(tempDir('gates-out-'), 'output');
		writeFileSync(output, '');
		const tasks = runStep(gatesStep('tasks'), {
			cwd,
			env: {
				...env,
				ABSENT: '',
				ELSEWHERE: '',
				CONCURRENCY: '1',
				GITHUB_OUTPUT: output,
				GITHUB_STEP_SUMMARY: `${output}.summary`,
			},
		});
		const written = readFileSync(output, 'utf8');
		const out = (key: string) => new RegExp(`^${key}=(.*)$`, 'm').exec(written)?.[1] ?? '';
		const TARGETS = out('targets');
		const run = runStep(gatesStep('run'), {
			cwd,
			env: { ...env, TARGETS, MOON_CONCURRENCY: '1' },
		});
		const report = runStep(gatesStep('report'), {
			cwd,
			env: { ...env, TARGETS, EXPECTED: out('expected') },
		});
		const ctx = [tasks, run, report].map((r) => r.stdout + r.stderr).join('\n---\n');
		return {
			statuses: [tasks.status, run.status, report.status],
			errors: report.stdout.split('\n').filter((l) => l.startsWith('::error::')),
			tasksErrors: tasks.stdout.split('\n').filter((l) => l.startsWith('::error::')),
			ctx,
		};
	};
	const withTest = (test: string[]) =>
		[
			'tasks:',
			...['lint', 'format', 'typecheck'].map((n) => `  ${n}: {command: 'echo ${n}'}`),
			...test,
			'',
		].join('\n');

	test.each([
		['the ordinary set', ["  test: {command: 'echo test'}"]],
		['an aggregator of deps', ["  unit: {command: 'echo unit'}", "  test: {deps: ['unit']}"]],
		[
			'expectFailure on a failing command',
			["  test: {script: 'exit 1', options: {expectFailure: true}}"],
		],
	])(
		'real moon, green: %s',
		(_name, lines) => {
			const r = gatesRun(moonRepo(withTest(lines)).dir);
			expect(r.statuses, r.ctx).toEqual([0, 0, 0]);
		},
		60_000,
	);

	const foreignTest = `  test: {script: 'exit 1', options: {os: '${FOREIGN_OS}'}}`;
	const NOOP_PROJECT = "tasks:\n  test: {command: 'noop'}\n";

	test.each([
		['in one project', undefined],
		['and test of another project is a noop', NOOP_PROJECT],
	])(
		'real moon, tasks red: os of another system, %s',
		(_name, b) => {
			const r = gatesRun(moonRepo(withTest([foreignTest]), b).dir);
			expect(r.statuses[0], r.ctx).toBe(1);
			expect(r.tasksErrors, r.ctx).toEqual([skipped('test')]);
		},
		60_000,
	);

	test('real moon, report red: a skip by checks is not closed by a noop of another project', () => {
		const line = "  test: {script: 'exit 1', checks: [{check: 'condition', script: 'true'}]}";
		const r = gatesRun(moonRepo(withTest([line]), NOOP_PROJECT).dir);
		expect(r.statuses, r.ctx).toEqual([0, 0, 1]);
		expect(r.errors, r.ctx).toEqual([notRun('test')]);
	}, 60_000);

	test.each([
		[
			'checks with a condition',
			"  test: {script: 'exit 1', checks: [{check: 'condition', script: 'true'}]}",
			notRun('test'),
		],
		[
			'allowFailure on a failing command',
			"  test: {script: 'exit 1', options: {allowFailure: true}}",
			hidden('a:test'),
		],
	])(
		'real moon, run green, report red: %s',
		(_name, line, error) => {
			const r = gatesRun(moonRepo(withTest([line])).dir);
			expect(r.statuses, r.ctx).toEqual([0, 0, 1]);
			expect(r.errors, r.ctx).toEqual([error]);
		},
		60_000,
	);

	// printf, not echo: the "RAN-<name>" marker is only in the output of an executed task, not in the text of the command,
	// which moon prints too.
	const task = (name: string, extra: string[] = [], tail = '') =>
		[`  ${name}:`, `    script: 'printf "RAN-%s\\n" ${name}${tail}'`, ...extra].join('\n');
	const project = (lintTail: string) =>
		[
			'tasks:',
			task('lint', ['    options:', "      runInCI: 'affected'"], lintTail),
			task('typecheck', ['    options:', "      runInCI: 'always'"]),
			task('test'),
			task('format', ['    options:', '      runInCI: false']),
			'',
		].join('\n');

	test('gates.yml steps on the real moon: shallow PR clone, runInCI and a failed check', () => {
		const { dir, remote } = moonRepo(project('; exit 1'));
		git(dir, 'checkout', '-b', 'feature');
		writeFileSync(join(dir, 'a', 'note'), 'x\n');
		git(dir, 'add', '-A');
		git(dir, 'commit', '-m', 'feature');
		git(dir, 'checkout', 'main');
		git(dir, 'merge', '--no-ff', '-m', 'merge', 'feature');
		git(dir, 'push', 'origin', 'HEAD:refs/pull/1/merge');
		git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
		const work = shallowPrCheckout(remote);
		temp.push(work);
		const control = tempDir('gates-control-');
		cpSync(work, control, { recursive: true });
		writeFileSync(join(control, 'a', 'moon.yml'), project(''));

		const env = prEnv();
		const output = join(tempDir('gates-out-'), 'output');
		const summary = `${output}.summary`;
		const tasks = (absent: string) => {
			writeFileSync(output, '');
			return runStep(gatesStep('tasks'), {
				cwd: work,
				env: {
					...env,
					ABSENT: absent,
					ELSEWHERE: '',
					CONCURRENCY: '1',
					GITHUB_OUTPUT: output,
					GITHUB_STEP_SUMMARY: summary,
				},
			});
		};

		const bare = tasks('');
		expect(bare.status, bare.stdout + bare.stderr).toBe(1);
		expect(bare.stdout).toContain(skipped('format'));

		const named = tasks('format');
		expect(named.status, named.stdout + named.stderr).toBe(0);
		expect(readFileSync(output, 'utf8')).toBe(
			outputs(':lint :typecheck :test', 'a:lint a:typecheck a:test'),
		);

		const run = (cwd: string) =>
			runStep(gatesStep('run'), {
				cwd,
				env: { ...env, TARGETS: ':lint :typecheck :test', MOON_CONCURRENCY: '1' },
			});
		const red = run(work);
		const log = red.stdout + red.stderr;
		expect(red.status, log).not.toBe(0);
		expect(log).toContain('RAN-lint');
		expect(log).toContain('RAN-typecheck');
		expect(log).toContain('RAN-test');
		expect(log).not.toContain('RAN-format');

		const green = run(control);
		expect(green.status, green.stdout + green.stderr).toBe(0);
	}, 60_000);
});
