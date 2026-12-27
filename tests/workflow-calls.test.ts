import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import {
	ACTION_USES,
	ACTIONS,
	type Call,
	callProblems,
	callsOf,
	type Contract,
	contractOf,
	declaresWorkflowCall,
	ownCalls,
	ownWorkflows,
	type Workflow,
	workflowCallOf,
	WORKFLOWS,
} from './testkit-calls.ts';

// Свой вызов reusable workflow и своего action должен укладываться в контракт цели: иначе workflow падает при запуске.
// Таблицу вызовов строит обход файлов, а не список в тесте: новый `uses:` попадает под проверку сам. Вызовы
// канон-файлов — в cross-workflow-calls.test.ts.
const rootFiles = [...ownWorkflows().keys()];
const rootCalls = ownCalls();
const calls = rootCalls;

describe('вызовы в рамках контракта цели', () => {
	test.each(
		calls.map(
			(c) =>
				[`${c.from}#${c.job}${c.step === null ? '' : `[${c.step}]`} → ${c.target}`, c] as const,
		),
	)('%s', (_name, call) => {
		expect(callProblems(call, contractOf(call.target))).toEqual([]);
	});
});

test('reusable workflow стека зовёт свой action по alxwlw/stack/…@v1: ./ у потребителя — его репозиторий', () => {
	const reusable = rootFiles.filter((f) =>
		declaresWorkflowCall((parseYaml(readFileSync(join(ROOT, f), 'utf8')) as Workflow).on),
	);
	expect(reusable.length).toBeGreaterThan(0);
	// Эти три берут action из чекаута своего же коммита, а не с v1; их шаги держит tests/canon-workflows.test.ts. По
	// именам, а не по приставке canon-: новый файл с `./.github/actions/…` исключением не становится.
	const ownCheckout = ['canon-publish.yml', 'canon-publish-registry.yml', 'canon-rollout.yml'].map(
		(f) => `${WORKFLOWS}${f}`,
	);
	const stepCalls = rootCalls.filter(
		(c) => c.step !== null && reusable.includes(c.from) && !ownCheckout.includes(c.from),
	);
	expect(stepCalls.length).toBeGreaterThan(0);
	for (const c of stepCalls)
		expect({ from: c.from, ref: c.ref }).toEqual({ from: c.from, ref: 'v1' });
});

test('свой setup с registry без registry-token-var: job несёт переменную умолчания action', () => {
	const action = parseYaml(readFileSync(join(ROOT, `${ACTIONS}setup/action.yml`), 'utf8')) as {
		runs?: { steps?: { env?: Record<string, unknown> }[] };
	};
	const defaults = (action.runs?.steps ?? []).flatMap((s) =>
		s.env?.DEFAULT_TOKEN_VAR === undefined ? [] : [s.env.DEFAULT_TOKEN_VAR],
	);
	// Умолчание задано в action.yml ровно одним шагом; тест не держит свою копию имени.
	expect(defaults).toHaveLength(1);
	const DEFAULT = defaults[0] as string;
	const rows = calls.filter(
		(c) =>
			c.target === `${ACTIONS}setup/action.yml` &&
			c.with.includes('registry') &&
			!c.with.includes('registry-token-var'),
	);
	const froms = rows.map((c) => c.from);
	expect(froms).toContain(`${WORKFLOWS}check.yml`);
	expect(froms).toContain(`${WORKFLOWS}sync.yml`);
	expect(froms).toContain(`${WORKFLOWS}gates.yml`);
	expect(froms).toContain(`${WORKFLOWS}renovate-post-sync.yml`);
	for (const c of rows) {
		expect({ from: c.from, has: Object.hasOwn(c.env, DEFAULT) }).toStrictEqual({
			from: c.from,
			has: true,
		});
	}
	// Умолчание получает секрет, который объявляет сам workflow.
	for (const c of rows.filter((r) =>
		['check.yml', 'sync.yml', 'gates.yml', 'renovate-post-sync.yml'].some(
			(f) => r.from === `${WORKFLOWS}${f}`,
		),
	)) {
		expect({ from: c.from, value: c.env[DEFAULT] }).toStrictEqual({
			from: c.from,
			value: '${{ secrets.registry-token }}',
		});
	}
});

test('проводка registry: свой setup в check.yml, sync.yml, gates.yml и renovate-post-sync.yml получает input registry самого workflow', () => {
	for (const f of ['check.yml', 'sync.yml', 'gates.yml', 'renovate-post-sync.yml']) {
		const wf = parseYaml(readFileSync(join(ROOT, WORKFLOWS, f), 'utf8')) as Workflow;
		const withs = Object.values(wf.jobs ?? {}).flatMap((j) =>
			(j.steps ?? []).flatMap((s) =>
				s.uses != null && ACTION_USES.exec(s.uses)?.[1] === 'setup' ? [s.with?.registry] : [],
			),
		);
		expect({ f, withs }).toStrictEqual({ f, withs: ['${{ inputs.registry }}'] });
	}
});

test('рассылка: параметры волн идут из переменных репозитория через входы canon-rollout.yml в окружение шага', () => {
	const caller = parseYaml(readFileSync(join(ROOT, '.github/workflows/rollout.yml'), 'utf8')) as {
		jobs?: Record<string, { with?: Record<string, string> }>;
	};
	const called = parseYaml(
		readFileSync(join(ROOT, '.github/workflows/canon-rollout.yml'), 'utf8'),
	) as { jobs?: Record<string, { steps?: { run?: string; env?: Record<string, string> }[] }> };
	const step = called.jobs?.rollout?.steps?.find((st) =>
		st.run?.endsWith('packages/engine/src/author-bin.mjs" rollout'),
	);
	expect(Object.keys(step?.env ?? {}).sort()).toStrictEqual([
		'ROLLOUT_WAVE_PAUSE_MINUTES',
		'ROLLOUT_WAVE_SIZE',
		'STACK_BOT_APP_ID',
		'STACK_BOT_PRIVATE_KEY',
		'VERSION',
	]);
	// Параметры волн — переменные репозитория, не секреты: их значение видно в логе и в настройках.
	expect(step?.env?.ROLLOUT_WAVE_SIZE).toBe('${{ inputs.wave-size }}');
	expect(step?.env?.ROLLOUT_WAVE_PAUSE_MINUTES).toBe('${{ inputs.wave-pause-minutes }}');
	expect(caller.jobs?.dispatch?.with?.['wave-size']).toBe('${{ vars.ROLLOUT_WAVE_SIZE }}');
	expect(caller.jobs?.dispatch?.with?.['wave-pause-minutes']).toBe(
		'${{ vars.ROLLOUT_WAVE_PAUSE_MINUTES }}',
	);
});

test('sync.yml: вход install объявлен — его передают копии канон-файла до 1.12.0', () => {
	const wf = parseYaml(readFileSync(join(ROOT, WORKFLOWS, 'sync.yml'), 'utf8')) as Workflow;
	expect(workflowCallOf(wf.on)?.inputs?.install).toMatchObject({ type: 'boolean', default: true });
});

describe('declaresWorkflowCall', () => {
	test.each([
		['нет on', undefined, false],
		['пустой on:', null, false],
		['on без workflow_call', { push: null }, false],
		['пустой workflow_call:', { workflow_call: null }, true],
		['workflow_call: {}', { workflow_call: {} }, true],
		['on: workflow_call', 'workflow_call', true],
		['on: push', 'push', false],
		['on: [workflow_call]', ['push', 'workflow_call'], true],
		['on: [push]', ['push'], false],
	] as const)('%s', (_name, on, expected) => {
		expect(declaresWorkflowCall(on as Workflow['on'])).toBe(expected);
	});

	test('ключ из прототипа не считается', () => {
		expect(declaresWorkflowCall({} as Workflow['on'])).toBe(false);
	});
});

describe('callProblems', () => {
	const call: Call = {
		from: 'f',
		job: 'j',
		step: null,
		target: 't.yml',
		ref: null,
		with: [],
		secrets: [],
		env: {},
	};
	const contract: Contract = {
		inputs: { a: { required: true }, b: { required: true, default: 1 }, c: {} },
		secrets: { s: { required: true }, o: {} },
	};
	const ok: Call = { ...call, with: ['a'], secrets: ['s'] };

	test('вызов в рамках контракта — без проблем', () => {
		expect(callProblems(ok, contract)).toEqual([]);
	});

	test('лишний ключ with — проблема с именем ключа', () => {
		const p = callProblems({ ...ok, with: ['a', 'zzz'] }, contract);
		expect(p).toHaveLength(1);
		expect(p[0]).toContain('with.zzz');
	});

	test('обязательный input без default не передан — проблема', () => {
		const p = callProblems({ ...ok, with: [] }, contract);
		expect(p).toHaveLength(1);
		expect(p[0]).toContain('with.a');
	});

	test('обязательный input с default можно не передавать', () => {
		expect(callProblems({ ...ok, with: ['a'] }, contract)).toEqual([]);
	});

	test('лишний секрет — проблема с именем секрета', () => {
		const p = callProblems({ ...ok, secrets: ['s', 'zzz'] }, contract);
		expect(p).toHaveLength(1);
		expect(p[0]).toContain('secrets.zzz');
	});

	test('обязательный секрет не передан — проблема', () => {
		const p = callProblems({ ...ok, secrets: [] }, contract);
		expect(p).toHaveLength(1);
		expect(p[0]).toContain('secrets.s');
	});

	test('secrets: inherit — секреты не сверяются', () => {
		expect(callProblems({ ...ok, secrets: 'inherit' }, contract)).toEqual([]);
	});

	test('inherit не отменяет сверку with', () => {
		expect(callProblems({ ...ok, secrets: 'inherit', with: ['a', 'zzz'] }, contract)).toHaveLength(
			1,
		);
	});
});

describe('callsOf', () => {
	test('action из чекаута движка — тот же action репозитория', () => {
		const text = 'jobs:\n  a:\n    steps:\n      - uses: ./.canon-engine/.github/actions/setup\n';
		expect(callsOf('f', text).map((c) => [c.target, c.ref])).toStrictEqual([
			['.github/actions/setup/action.yml', null],
		]);
	});

	test('workflow без jobs — вызовов нет, джоб без env — пустое окружение', () => {
		expect(callsOf('f', 'name: x\n')).toStrictEqual([]);
		const text = 'jobs:\n  a:\n    steps:\n      - uses: ./.github/actions/setup\n';
		expect(callsOf('f', text).map((c) => c.env)).toStrictEqual([{}]);
	});

	test('находит jobs.*.uses и steps.*.uses своего репо обоих видов, сторонние пропускает', () => {
		const text = [
			'jobs:',
			'  a:',
			'    uses: alxwlw/stack/.github/workflows/check.yml@main',
			'    secrets: inherit',
			'  b:',
			'    uses: ./.github/workflows/sync.yml',
			'    with: { version: x }',
			'  c:',
			'    uses: other/repo/.github/workflows/check.yml@v1',
			'  d:',
			'    env: { T: x }',
			'    steps:',
			'      - uses: actions/checkout@v7',
			'      - uses: alxwlw/stack/.github/actions/setup@v1',
			'        with: { install: false, registry: r }',
			'      - run: echo',
			'      - uses: ./.github/actions/setup',
			'      - uses: other/repo/.github/actions/setup@v1',
		].join('\n');
		const got = callsOf('f', text);
		expect(got).toHaveLength(4);
		expect(got).toStrictEqual([
			{
				from: 'f',
				job: 'a',
				step: null,
				target: '.github/workflows/check.yml',
				ref: 'main',
				with: [],
				secrets: 'inherit',
				env: {},
			},
			{
				from: 'f',
				job: 'b',
				step: null,
				target: '.github/workflows/sync.yml',
				ref: null,
				with: ['version'],
				secrets: [],
				env: {},
			},
			{
				from: 'f',
				job: 'd',
				step: 1,
				target: '.github/actions/setup/action.yml',
				ref: 'v1',
				with: ['install', 'registry'],
				secrets: [],
				env: { T: 'x' },
			},
			{
				from: 'f',
				job: 'd',
				step: 3,
				target: '.github/actions/setup/action.yml',
				ref: null,
				with: [],
				secrets: [],
				env: { T: 'x' },
			},
		]);
	});
});

describe('contractOf', () => {
	test('action: inputs из action.yml, секретов нет', () => {
		const c = contractOf('.github/actions/setup/action.yml');
		expect(Object.keys(c.inputs).toSorted()).toStrictEqual([
			'git-identity',
			'install',
			'registry',
			'registry-scope',
			'registry-token-var',
			'working-directory',
		]);
		expect(c.secrets).toStrictEqual({});
	});

	test('workflow без workflow_call — ошибка с путём, а не пустой контракт', () => {
		expect(() => contractOf('.github/workflows/ci.yml')).toThrow(
			'.github/workflows/ci.yml: нет on.workflow_call',
		);
	});

	test.each<[string, Workflow['on']]>([
		['пустой on:', null],
		['on без workflow_call', {}],
		['on строкой', 'workflow_call'],
	])('workflowCallOf: %s — null', (_name, on) => {
		expect(workflowCallOf(on)).toBeNull();
	});

	test('action, которого нет, — ошибка с путём, а не пустой контракт', () => {
		expect(() => contractOf('.github/actions/setpu/action.yml')).toThrow(
			'.github/actions/setpu/action.yml',
		);
	});
});
