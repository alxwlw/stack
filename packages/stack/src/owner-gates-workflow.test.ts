import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
} from '../../engine/src/testkit.ts';
import { runStep, type WorkflowStep } from './testkit-owner-step.ts';

type Step = WorkflowStep & {
	id?: string;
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

test('gates.yml: входы, секрет и права — как в контракте', () => {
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

test('gates.yml: один job, без своего concurrency, черновик пропускается', () => {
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

test('gates.yml: checkout → setup → состав → запуск', () => {
	const steps = gates().jobs?.gates?.steps ?? [];
	expect(steps.map((s) => s.uses ?? s.id)).toEqual([
		'actions/checkout@v7',
		'alxwlw/stack/.github/actions/setup@v1',
		'tasks',
		'run',
	]);
	const [checkout, setup, tasks, run] = steps;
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
	for (const s of [tasks, run]) {
		expect(s?.shell).toBe('bash');
		expect(s?.run).not.toContain('${{');
	}
});

// runInCI задачи у проекта; undefined — опции нет.
type RunInCI = boolean | 'skip' | undefined;
type Projects = Record<string, Record<string, RunInCI>>;
const ALL = { lint: true, format: true, typecheck: true, test: true } as const;
const without = (...names: string[]): Record<string, RunInCI> =>
	Object.fromEntries(Object.entries(ALL).filter(([n]) => !names.includes(n)));

type Inputs = { absent?: string; elsewhere?: string; concurrency?: string };

/** Шаг tasks с подменой moon: она отдаёт `projects` в форме `moon query tasks` или падает. */
function runTasks(
	projects: Projects,
	inputs: Inputs = {},
	moon?: string,
): { status: number | null; errors: string[]; output: string; summary: string; stderr: string } {
	const dir = mkdtempSync(join(tmpdir(), 'gates-tasks-'));
	const json = join(dir, 'tasks.json');
	writeFileSync(
		json,
		JSON.stringify({
			tasks: Object.fromEntries(
				Object.entries(projects).map(([project, tasks]) => [
					project,
					Object.fromEntries(
						Object.entries(tasks).map(([name, runInCI]) => [name, { options: { runInCI } }]),
					),
				]),
			),
			options: {},
		}),
	);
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
	`::error::gates: ${input}: неизвестная задача «${name}»; допустимы lint, format, typecheck, test`;
const missing = (name: string) =>
	`::error::gates: задачи «${name}» нет ни у одного проекта; если так и задумано, назовите её в absent`;
const skipped = (name: string) =>
	`::error::gates: задача «${name}» есть, но CI её не запустит: у всех проектов runInCI false или skip; назовите её в absent или elsewhere`;
const concurrencyError = (value: string) =>
	`::error::gates: concurrency: нужно целое число от 1, получено «${value}»`;
const EVERY = 'targets=:lint :format :typecheck :test\n';

type Ok = [string, Projects, Inputs, string];
const OK: Ok[] = [
	['все четыре у одного проекта', { a: ALL }, {}, EVERY],
	[
		'задачи разложены по проектам, format в absent',
		{ a: { lint: true }, b: { test: true, typecheck: true } },
		{ absent: 'format' },
		'targets=:lint :typecheck :test\n',
	],
	[
		'вход делится по пробелам и переводам строк',
		{ a: { lint: true, test: true } },
		{ absent: ' typecheck\n format ' },
		'targets=:lint :test\n',
	],
	[
		'повтор имени внутри входа — не ошибка',
		{ a: without('format') },
		{ absent: 'format format' },
		'targets=:lint :typecheck :test\n',
	],
	[
		'absent и elsewhere вместе',
		{ a: without('typecheck') },
		{ absent: 'typecheck', elsewhere: 'test' },
		'targets=:lint :format\n',
	],
	[
		'runInCI false у одного проекта, true у другого',
		{ a: { ...ALL, test: false }, b: { test: true } },
		{},
		EVERY,
	],
	[
		'runInCI false названа в absent',
		{ a: { ...ALL, test: false } },
		{ absent: 'test' },
		'targets=:lint :format :typecheck\n',
	],
	[
		'runInCI false названа в elsewhere',
		{ a: { ...ALL, test: false } },
		{ elsewhere: 'test' },
		'targets=:lint :format :typecheck\n',
	],
	['опции runInCI нет — задача идёт', { a: { ...ALL, test: undefined } }, {}, EVERY],
];

test.each(OK)('шаг tasks: %s', (_name, projects, inputs, output) => {
	const r = runTasks(projects, inputs);
	expect({ status: r.status, errors: r.errors, output: r.output }).toStrictEqual({
		status: 0,
		errors: [],
		output,
	});
});

type Red = [string, Projects, Inputs, string[]];
const RED: Red[] = [
	['задачи нет', { a: without('test') }, {}, [missing('test')]],
	['runInCI false', { a: { ...ALL, test: false } }, {}, [skipped('test')]],
	['runInCI skip', { a: { ...ALL, test: 'skip' } }, {}, [skipped('test')]],
	[
		'в absent названа задача, которая идёт',
		{ a: ALL },
		{ absent: 'test' },
		['::error::gates: «test» названа в absent, но задача есть; уберите её из входа'],
	],
	[
		'в elsewhere названа задача, которой нет',
		{ a: without('test') },
		{ elsewhere: 'test' },
		['::error::gates: «test» названа в elsewhere, но задачи нет ни у одного проекта'],
	],
	['неизвестное имя в absent', { a: ALL }, { absent: 'build' }, [unknown('absent', 'build')]],
	[
		'неизвестное имя в elsewhere',
		{ a: ALL },
		{ elsewhere: 'Lint' },
		[unknown('elsewhere', 'Lint')],
	],
	[
		'имя в обоих входах',
		{ a: ALL },
		{ absent: 'test', elsewhere: 'test' },
		['::error::gates: «test» названа и в absent, и в elsewhere'],
	],
	[
		'целей не осталось',
		{ a: ALL },
		{ elsewhere: 'lint format typecheck test' },
		['::error::gates: запускать нечего: все четыре задачи названы в absent или elsewhere'],
	],
	[
		'проектов с задачами нет',
		{},
		{},
		[missing('lint'), missing('format'), missing('typecheck'), missing('test')],
	],
	...['0', '', 'four', '1.5'].map((value): Red => [
		`concurrency «${value}»`,
		{ a: ALL },
		{ concurrency: value },
		[concurrencyError(value)],
	]),
	[
		'все проблемы за один прогон',
		{ a: without('test') },
		{ absent: 'build', concurrency: '0' },
		[unknown('absent', 'build'), missing('test'), concurrencyError('0')],
	],
];

test.each(RED)('шаг tasks краснеет: %s', (_name, projects, inputs, errors) => {
	const r = runTasks(projects, inputs);
	expect({
		status: r.status,
		errors: r.errors,
		output: r.output,
		summary: r.summary,
	}).toStrictEqual({ status: 1, errors, output: '', summary: '' });
});

test('шаг tasks: moon упал — шаг падает с его сообщением', () => {
	const r = runTasks({}, {}, 'echo boom >&2\nexit 1');
	expect(r.status).not.toBe(0);
	expect(r.stderr).toContain('boom');
	expect(r.output).toBe('');
	expect(r.errors).toEqual([]);
});

test('шаг tasks: сводка называет запущенные, отсутствующие и чужие', () => {
	const full = runTasks({ a: without('format') }, { absent: 'format', elsewhere: 'test' });
	expect(full.summary.split('\n').filter((l) => l.startsWith('- '))).toEqual([
		'- запускаются: lint, typecheck',
		'- нет в CI (absent): format',
		'- идут в другом job (elsewhere): test',
	]);
	const empty = runTasks({ a: ALL });
	expect(empty.summary.split('\n').filter((l) => l.startsWith('- '))).toEqual([
		'- запускаются: lint, format, typecheck, test',
	]);
});

describe('на настоящем moon', () => {
	let restore: () => void;
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => {
		restore();
	});

	// printf, а не echo: маркер «RAN-<имя>» есть только в выводе выполненной задачи, не в тексте команды,
	// который moon тоже печатает.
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

	test('шаги gates.yml на настоящем moon: мелкий клон PR, runInCI и упавшая проверка', () => {
		const pin = readFileSync(join(ROOT, '.prototools'), 'utf8')
			.split('\n')
			.find((l) => l.startsWith('moon ='));
		expect(pin).toBeDefined();
		const { dir, remote } = gitRepo({
			'.prototools': `${pin}\n`,
			'.gitignore': '.moon/cache\n',
			'.moon/workspace.yml': "projects:\n  a: 'a'\nvcs:\n  defaultBranch: main\n",
			'a/moon.yml': project('; exit 1'),
		});
		git(dir, 'checkout', '-b', 'feature');
		writeFileSync(join(dir, 'a', 'note'), 'x\n');
		git(dir, 'add', '-A');
		git(dir, 'commit', '-m', 'feature');
		git(dir, 'checkout', 'main');
		git(dir, 'merge', '--no-ff', '-m', 'merge', 'feature');
		git(dir, 'push', 'origin', 'HEAD:refs/pull/1/merge');
		git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
		const work = shallowPrCheckout(remote);
		const control = mkdtempSync(join(tmpdir(), 'gates-control-'));
		cpSync(work, control, { recursive: true });
		writeFileSync(join(control, 'a', 'moon.yml'), project(''));

		const env: NodeJS.ProcessEnv = {
			...Object.fromEntries(
				Object.entries(process.env).filter(
					([k]) => !/^(CI|GITHUB_\w+|RUNNER_\w+|MOON_\w+)$/.test(k),
				),
			),
			CI: 'true',
			GITHUB_ACTIONS: 'true',
			GITHUB_EVENT_NAME: 'pull_request',
			GITHUB_BASE_REF: 'main',
			GITHUB_REF: 'refs/pull/1/merge',
			PATH: `${dirname(protoBin('moon'))}:${process.env.PATH}`,
		};
		const output = join(mkdtempSync(join(tmpdir(), 'gates-out-')), 'output');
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
		expect(readFileSync(output, 'utf8')).toBe('targets=:lint :typecheck :test\n');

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
