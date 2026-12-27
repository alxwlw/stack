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

test('gates.yml: checkout → setup → состав → запуск → отчёт', () => {
	const steps = gates().jobs?.gates?.steps ?? [];
	expect(steps.map((s) => s.uses ?? s.id)).toEqual([
		'actions/checkout@v7',
		'alxwlw/stack/.github/actions/setup@v1',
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
	// Отчёт читается только после зелёного запуска: своего if у шага нет.
	expect(report).not.toHaveProperty('if');
	for (const s of [tasks, run, report]) {
		expect(s?.shell).toBe('bash');
		expect(s?.run).not.toContain('${{');
	}
	// Имена видны в интерфейсе: без name шаг подписан командой из run.
	expect([tasks?.name, run?.name, report?.name]).toStrictEqual([
		'check the set of tasks',
		'run the tasks',
		'check the moon report',
	]);
});

// runInCI задачи у проекта (undefined — опции нет) или поля задачи, как их отдаёт `moon query tasks`.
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

// bunfig.toml вызывающего с preload, который падает: шаги не должны его исполнять.
const writeFailingBunfig = (dir: string): void => {
	writeFileSync(join(dir, 'bunfig.toml'), 'preload = ["./boom.ts"]\n');
	writeFileSync(join(dir, 'boom.ts'), "throw new Error('preload вызывающего');\n");
};

/** Шаг tasks с подменой moon: она отдаёт `projects` в форме `moon query tasks` или падает. */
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
	['все четыре у одного проекта', { a: ALL }, {}, EVERY],
	[
		'задачи разложены по проектам, format в absent',
		{ a: { lint: true }, b: { test: true, typecheck: true } },
		{ absent: 'format' },
		outputs(':lint :typecheck :test', 'a:lint b:typecheck b:test'),
	],
	[
		'вход делится по пробелам и переводам строк',
		{ a: { lint: true, test: true } },
		{ absent: ' typecheck\n format ' },
		outputs(':lint :test', 'a:lint a:test'),
	],
	[
		'повтор имени внутри входа — не ошибка',
		{ a: without('format') },
		{ absent: 'format format' },
		outputs(':lint :typecheck :test', 'a:lint a:typecheck a:test'),
	],
	[
		'absent и elsewhere вместе',
		{ a: without('typecheck') },
		{ absent: 'typecheck', elsewhere: 'test' },
		outputs(':lint :format', 'a:lint a:format'),
	],
	[
		'runInCI false у одного проекта, true у другого',
		{ a: { ...ALL, test: false }, b: { test: true } },
		{},
		outputs(':lint :format :typecheck :test', 'a:lint a:format a:typecheck b:test'),
	],
	[
		'runInCI false названа в absent',
		{ a: { ...ALL, test: false } },
		{ absent: 'test' },
		outputs(':lint :format :typecheck', 'a:lint a:format a:typecheck'),
	],
	[
		'runInCI false названа в elsewhere',
		{ a: { ...ALL, test: false } },
		{ elsewhere: 'test' },
		outputs(':lint :format :typecheck', 'a:lint a:format a:typecheck'),
	],
	['опции runInCI нет — задача идёт', { a: { ...ALL, test: undefined } }, {}, EVERY],
	[
		'noop с deps — агрегатор',
		{ a: { ...ALL, test: { ...NOOP, deps: [{ target: 'a:u' }] } } },
		{},
		EVERY,
	],
	['noop со script', { a: { ...ALL, test: { ...NOOP, script: 'noop && true' } } }, {}, EVERY],
	[
		'os чужой системы названа в absent',
		{ a: { ...ALL, test: FOREIGN_NOOP } },
		{ absent: 'test' },
		outputs(':lint :format :typecheck', 'a:lint a:format a:typecheck'),
	],
	[
		'os чужой системы названа в elsewhere',
		{ a: { ...ALL, test: FOREIGN_NOOP } },
		{ elsewhere: 'test' },
		outputs(':lint :format :typecheck', 'a:lint a:format a:typecheck'),
	],
	[
		'os чужой системы у одного проекта, своей у другого',
		{
			a: { ...ALL, test: FOREIGN_NOOP },
			b: { test: { command: 'echo', options: { os: [OWN_OS] } } },
		},
		{},
		outputs(':lint :format :typecheck :test', 'a:lint a:format a:typecheck b:test'),
	],
	['noop другого проекта не входит в expected', { a: ALL, b: { test: NOOP } }, {}, EVERY],
	[
		'задача в двух проектах — в expected обе',
		{ a: ALL, b: { test: true } },
		{},
		outputs(':lint :format :typecheck :test', 'a:lint a:format a:typecheck a:test b:test'),
	],
	[
		'os списком, своя система не первая',
		{ a: { ...ALL, test: { command: 'echo', options: { os: [FOREIGN_OS, OWN_OS] } } } },
		{},
		EVERY,
	],
	[
		'noop без deps названа в absent',
		{ a: { ...ALL, test: NOOP } },
		{ absent: 'test' },
		outputs(':lint :format :typecheck', 'a:lint a:format a:typecheck'),
	],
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
	[
		'os чужой системы у единственной задачи',
		{ a: { ...ALL, test: FOREIGN_NOOP } },
		{},
		[skipped('test')],
	],
	[
		'os чужой системы, а команду moon показывает',
		{ a: { ...ALL, test: { command: 'echo', options: { os: [FOREIGN_OS] } } } },
		{},
		[skipped('test')],
	],
	['задачи нет', { a: without('test') }, {}, [missing('test')]],
	['runInCI false', { a: { ...ALL, test: false } }, {}, [skipped('test')]],
	['noop без script и deps', { a: { ...ALL, test: NOOP } }, {}, [missing('test')]],
	[
		'noop с os своей системы',
		{ a: { ...ALL, test: { command: 'noop', options: { os: [OWN_OS] } } } },
		{},
		[missing('test')],
	],
	['runInCI skip', { a: { ...ALL, test: 'skip' } }, {}, [skipped('test')]],
	[
		'в absent названа задача, которая идёт',
		{ a: ALL },
		{ absent: 'test' },
		['::error::gates: "test" is named in absent, but the task exists; remove it from the input'],
	],
	[
		'в elsewhere названа задача, которой нет',
		{ a: without('test') },
		{ elsewhere: 'test' },
		['::error::gates: "test" is named in elsewhere, but no project has the task'],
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
		['::error::gates: "test" is named in both absent and elsewhere'],
	],
	[
		'целей не осталось',
		{ a: ALL },
		{ elsewhere: 'lint format typecheck test' },
		['::error::gates: nothing to run: all four tasks are named in absent or elsewhere'],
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

test('шаг tasks: preload из bunfig.toml вызывающего не исполняется', () => {
	const r = runTasks({ a: ALL }, {}, undefined, true);
	expect({ status: r.status, output: r.output }).toStrictEqual({ status: 0, output: EVERY });
});

test('шаг tasks: сводка называет запущенные, отсутствующие и чужие', () => {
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

/** Шаг report в каталоге с отчётом `report`; null — отчёта нет. */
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
	// Шаг печатает путь отчёта от своего cwd — каталога без симлинков.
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

// Отчёт формы moon: кроме задач в нём есть действия без цели.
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
		'у одного проекта пропущена, у другого выполнена',
		':test',
		'a:test b:test',
		reportOf([
			['a:test', 'skipped'],
			['b:test', 'passed'],
		]),
		[],
	],
	[
		'passed у задачи вне EXPECTED цель не засчитывает',
		':test',
		'a:test',
		reportOf([
			['a:test', 'skipped'],
			['b:test', 'passed'],
		]),
		[notRun('test')],
	],
	[
		'пропущена у всех проектов',
		':test',
		'a:test',
		reportOf([['a:test', 'skipped']]),
		[notRun('test')],
	],
	['действия у цели нет', ':lint', 'a:lint', reportOf([['a:test', 'passed']]), [notRun('lint')]],
	[
		'из двух целей пропущена одна',
		':lint :test',
		'a:lint a:test',
		reportOf([
			['a:lint', 'passed'],
			['a:test', 'skipped'],
		]),
		[notRun('test')],
	],
	['упавшая цель', ':test', 'a:test', reportOf([['a:test', 'failed']]), [hidden('a:test')]],
	[
		'упавшая задача вне EXPECTED',
		':test',
		'a:test',
		reportOf([
			['a:test', 'passed'],
			['b:test', 'failed'],
		]),
		[hidden('b:test')],
	],
	[
		'упавшая задача из deps и пропущенная цель разом',
		':test',
		'a:test',
		reportOf([
			['a:build', 'failed'],
			['a:test', 'skipped'],
		]),
		[notRun('test'), hidden('a:build')],
	],
	['отчёта нет', ':test', 'a:test', null, [NO_REPORT]],
	['отчёт не JSON', ':test', 'a:test', 'not json', [NO_REPORT]],
];

test.each(REPORTS)('шаг report: %s', (_name, targets, expected, report, errors) => {
	expect(runReport(targets, expected, report)).toStrictEqual({
		status: errors.length === 0 ? 0 : 1,
		errors,
	});
});

test('шаг report: preload из bunfig.toml вызывающего не исполняется', () => {
	const report = reportOf([['a:test', 'passed']]);
	expect(runReport(':test', 'a:test', report, true)).toStrictEqual({ status: 0, errors: [] });
});

describe('на настоящем moon', () => {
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
	// Репозиторий с пином moon из корня стека: проект `a` и, если задан `b`, второй.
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
	// Окружение PR-джоба: своё окружение CI и MOON_* из него убрано.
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
	// Шаги tasks → run → report по очереди, как в job: следующий получает цели первого.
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
		['обычный набор', ["  test: {command: 'echo test'}"]],
		['агрегатор из deps', ["  unit: {command: 'echo unit'}", "  test: {deps: ['unit']}"]],
		[
			'expectFailure на упавшей команде',
			["  test: {script: 'exit 1', options: {expectFailure: true}}"],
		],
	])(
		'настоящий moon, зелёный: %s',
		(_name, lines) => {
			const r = gatesRun(moonRepo(withTest(lines)).dir);
			expect(r.statuses, r.ctx).toEqual([0, 0, 0]);
		},
		60_000,
	);

	const foreignTest = `  test: {script: 'exit 1', options: {os: '${FOREIGN_OS}'}}`;
	const NOOP_PROJECT = "tasks:\n  test: {command: 'noop'}\n";

	test.each([
		['в одном проекте', undefined],
		['а у другого проекта test — noop', NOOP_PROJECT],
	])(
		'настоящий moon, tasks красный: os чужой системы, %s',
		(_name, b) => {
			const r = gatesRun(moonRepo(withTest([foreignTest]), b).dir);
			expect(r.statuses[0], r.ctx).toBe(1);
			expect(r.tasksErrors, r.ctx).toEqual([skipped('test')]);
		},
		60_000,
	);

	test('настоящий moon, report красный: пропуск по checks не закрывает noop другого проекта', () => {
		const line = "  test: {script: 'exit 1', checks: [{check: 'condition', script: 'true'}]}";
		const r = gatesRun(moonRepo(withTest([line]), NOOP_PROJECT).dir);
		expect(r.statuses, r.ctx).toEqual([0, 0, 1]);
		expect(r.errors, r.ctx).toEqual([notRun('test')]);
	}, 60_000);

	test.each([
		[
			'checks с условием',
			"  test: {script: 'exit 1', checks: [{check: 'condition', script: 'true'}]}",
			notRun('test'),
		],
		[
			'allowFailure на упавшей команде',
			"  test: {script: 'exit 1', options: {allowFailure: true}}",
			hidden('a:test'),
		],
	])(
		'настоящий moon, run зелёный, report красный: %s',
		(_name, line, error) => {
			const r = gatesRun(moonRepo(withTest([line])).dir);
			expect(r.statuses, r.ctx).toEqual([0, 0, 1]);
			expect(r.errors, r.ctx).toEqual([error]);
		},
		60_000,
	);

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
