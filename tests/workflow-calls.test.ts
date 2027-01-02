import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import {
	ACTION_USES,
	type Call,
	callProblems,
	callsOf,
	ceilingCallsOf,
	type Contract,
	contractOf,
	declaresWorkflowCall,
	excess,
	expectRegistryTokenEnv,
	groupOf,
	ownCalls,
	ownWorkflow,
	ownWorkflows,
	permissionRequests,
	type Workflow,
	workflowCallOf,
	WORKFLOWS,
} from './testkit-calls.ts';

// A call this repository makes to a reusable workflow or an action of its own must fit the contract of the target:
// otherwise the workflow fails at start. The call table is built by walking files, not by a list in the test: a new
// `uses:` is checked automatically. Calls of canon files are checked by the canon repository.
const rootFiles = [...ownWorkflows().keys()];
const rootCalls = ownCalls();
const calls = rootCalls;

test("the walk finds the repository's own calls", () => {
	const pairs = new Set(rootCalls.map((c) => `${c.from} → ${c.target}`));
	const W = WORKFLOWS;
	const action = (name: string) => `.github/actions/${name}/action.yml`;
	expect([...pairs].toSorted()).toStrictEqual([
		`${W}canon-github-release.yml → ${action('setup')}`,
		`${W}canon-publish-registry.yml → ${action('canon-publish')}`,
		`${W}canon-publish-registry.yml → ${action('setup')}`,
		`${W}canon-publish.yml → ${action('canon-publish')}`,
		`${W}canon-publish.yml → ${action('setup')}`,
		`${W}canon-rollout.yml → ${action('setup')}`,
		`${W}check.yml → ${action('setup')}`,
		`${W}ci.yml → ${action('setup')}`,
		`${W}ci.yml → ${action('sidecar')}`,
		`${W}gates.yml → ${action('setup')}`,
		`${W}github-release.yml → ${W}canon-github-release.yml`,
		`${W}publish.yml → ${action('setup')}`,
		`${W}publish.yml → ${W}canon-publish.yml`,
		`${W}renovate-post-sync.yml → ${action('setup')}`,
		`${W}renovate-self.yml → ${W}renovate.yml`,
		`${W}sync.yml → ${action('setup')}`,
	]);
	// A floor: the calls of the repository's own actions from steps that exist: ci.yml 14, canon-publish.yml and canon-publish-registry.yml
	// two each, canon-github-release, canon-rollout, check, gates, publish, renovate-post-sync and sync one each. New ones only raise it.
	expect(rootCalls.filter((c) => c.step !== null).length).toBeGreaterThanOrEqual(25);
});

describe('calls within the contract of the target', () => {
	test.each(
		calls.map(
			(c) =>
				[`${c.from}#${c.job}${c.step === null ? '' : `[${c.step}]`} → ${c.target}`, c] as const,
		),
	)('%s', (_name, call) => {
		expect(callProblems(call, contractOf(call.target))).toEqual([]);
	});
});

test('a reusable workflow of this repository calls its own action by alxwlw/keepcanon/…@v1: ./ in a consumer is its repository', () => {
	const reusable = rootFiles.filter((f) =>
		declaresWorkflowCall((parseYaml(readFileSync(join(ROOT, f), 'utf8')) as Workflow).on),
	);
	expect(reusable.length).toBeGreaterThan(0);
	// These four take the action from a checkout of their own commit, not from v1; tests/canon-workflows.test.ts checks their steps. By
	// name, not by the canon- prefix: a new file with `./.github/actions/…` does not become an exception.
	const ownCheckout = [
		'canon-github-release.yml',
		'canon-publish.yml',
		'canon-publish-registry.yml',
		'canon-rollout.yml',
	].map((f) => `${WORKFLOWS}${f}`);
	const stepCalls = rootCalls.filter(
		(c) => c.step !== null && reusable.includes(c.from) && !ownCheckout.includes(c.from),
	);
	expect(stepCalls.length).toBeGreaterThan(0);
	for (const c of stepCalls)
		expect({ from: c.from, ref: c.ref }).toEqual({ from: c.from, ref: 'v1' });
});

test("the repository's own setup with registry without registry-token-var: the job carries the default variable of the action", () => {
	expectRegistryTokenEnv(calls);
});

test("registry wiring: the repository's own setup in check.yml, sync.yml, gates.yml and renovate-post-sync.yml gets the registry input of the workflow itself", () => {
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

// Renovate of this repository runs only under the GitHub App: no owner PAT is passed into the call.
test('renovate-self.yml: exactly app-id and app-private-key from the App secrets go into renovate.yml', () => {
	expect(ownWorkflow('renovate-self.yml').jobs?.renovate?.secrets).toStrictEqual({
		'app-id': '${{ secrets.RENOVATE_APP_ID }}',
		'app-private-key': '${{ secrets.RENOVATE_APP_PRIVATE_KEY }}',
	});
});

test('rollout: the wave parameters go from the canon-rollout.yml inputs into the step environment', () => {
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
	// The wave parameters are repository variables, not secrets: their value is visible in the log and in the settings.
	expect(step?.env?.ROLLOUT_WAVE_SIZE).toBe('${{ inputs.wave-size }}');
	expect(step?.env?.ROLLOUT_WAVE_PAUSE_MINUTES).toBe('${{ inputs.wave-pause-minutes }}');
});

test('sync.yml: the install input is declared, canon file copies before 1.12.0 pass it', () => {
	const wf = parseYaml(readFileSync(join(ROOT, WORKFLOWS, 'sync.yml'), 'utf8')) as Workflow;
	expect(workflowCallOf(wf.on)?.inputs?.install).toMatchObject({ type: 'boolean', default: true });
});

// Neither the hygiene rule (it sees one file) nor actionlint sees that caller and callee agree: a permission
// the caller does not give makes the whole workflow invalid ("Error calling workflow … is requesting …"), and
// equal concurrency groups mean a deadlock or a cancelled caller.
const ceilingCalls = [...ownWorkflows()].flatMap(([p, t]) => ceilingCallsOf(p, t));
const ceilingRows = ceilingCalls.map((c) => [`${c.from}#${c.job} → ${c.callee}`, c] as const);

test('the ceiling and groups are collected for every own job with uses:', () => {
	expect(ceilingCalls.length).toBeGreaterThan(0);
	expect(ceilingCalls.map((c) => `${c.from}#${c.job}`)).toStrictEqual(
		rootCalls.filter((c) => c.step === null).map((c) => `${c.from}#${c.job}`),
	);
});

test.each(ceilingRows)(
	'the callee permissions are not wider than the caller permissions: %s',
	(_name, { ceiling, callee }) => {
		// An empty list on either side would mean the test checks nothing.
		expect(ceiling).not.toBeUndefined();
		const requests = permissionRequests(callee);
		expect(requests.length).toBeGreaterThan(0);
		expect(requests.flatMap((request) => excess(ceiling, request))).toStrictEqual([]);
	},
);

test.each(ceilingRows)(
	'the caller concurrency group does not coincide with the callee groups: %s',
	(_name, { callee, callerGroups }) => {
		const wf = ownWorkflow(callee);
		const taken = [
			...groupOf(wf.concurrency),
			...Object.values(wf.jobs ?? {}).flatMap((j) => groupOf(j.concurrency)),
		].map((g) => g.toLowerCase());
		expect(callerGroups.length).toBeGreaterThan(0);
		for (const g of callerGroups) expect(taken).not.toContain(g.toLowerCase());
	},
);

describe('a job with uses: has no timeout-minutes', () => {
	const usesJobs = (text: string) =>
		Object.values((parseYaml(text) as Workflow).jobs ?? {}).filter((j) => j.uses !== undefined);

	test('there is something to check', () => {
		expect([...ownWorkflows().values()].flatMap(usesJobs).length).toBeGreaterThan(0);
	});

	test.each([...ownWorkflows()])('%s', (_path, text) => {
		for (const j of usesJobs(text)) expect(j['timeout-minutes']).toBeUndefined();
	});
});

describe('ceilingCallsOf', () => {
	test('job permissions outweigh the top-level ones, groups come from workflow and job, a foreign uses: is skipped', () => {
		const text = [
			'permissions: { contents: read }',
			'concurrency: top',
			'jobs:',
			'  a:',
			'    uses: ./.github/workflows/check.yml',
			'  b:',
			'    uses: alxwlw/keepcanon/.github/workflows/sync.yml@v1',
			'    permissions: { contents: write }',
			'    concurrency: { group: own }',
			'  c:',
			'    uses: other/repo/.github/workflows/check.yml@v1',
			'  d:',
			'    steps:',
			'      - run: echo',
		].join('\n');
		expect(ceilingCallsOf('f', text)).toStrictEqual([
			{
				from: 'f',
				job: 'a',
				callee: 'check.yml',
				ceiling: { contents: 'read' },
				callerGroups: ['top'],
			},
			{
				from: 'f',
				job: 'b',
				callee: 'sync.yml',
				ceiling: { contents: 'write' },
				callerGroups: ['top', 'own'],
			},
		]);
	});

	test.each([
		['absent', undefined, []],
		['null', null, []],
		['a string', 'g', ['g']],
		['the group field', { group: 'g' }, ['g']],
		['without group', { 'cancel-in-progress': true }, []],
		['group is not a string', { group: 7 }, []],
	])('groupOf: concurrency %s', (_name, concurrency, expected) => {
		expect(groupOf(concurrency)).toStrictEqual(expected);
	});
});

describe('declaresWorkflowCall', () => {
	test.each([
		['no on', undefined, false],
		['empty on:', null, false],
		['on without workflow_call', { push: null }, false],
		['empty workflow_call:', { workflow_call: null }, true],
		['workflow_call: {}', { workflow_call: {} }, true],
		['on: workflow_call', 'workflow_call', true],
		['on: push', 'push', false],
		['on: [workflow_call]', ['push', 'workflow_call'], true],
		['on: [push]', ['push'], false],
	] as const)('%s', (_name, on, expected) => {
		expect(declaresWorkflowCall(on as Workflow['on'])).toBe(expected);
	});

	test('a key from the prototype does not count', () => {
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

	test('a call within the contract has no problems', () => {
		expect(callProblems(ok, contract)).toEqual([]);
	});

	test('an extra with key is a problem that names the key', () => {
		const p = callProblems({ ...ok, with: ['a', 'zzz'] }, contract);
		expect(p).toHaveLength(1);
		expect(p[0]).toContain('with.zzz');
	});

	test('a required input without a default not passed is a problem', () => {
		const p = callProblems({ ...ok, with: [] }, contract);
		expect(p).toHaveLength(1);
		expect(p[0]).toContain('with.a');
	});

	test('a required input with a default may be omitted', () => {
		expect(callProblems({ ...ok, with: ['a'] }, contract)).toEqual([]);
	});

	test('an extra secret is a problem that names the secret', () => {
		const p = callProblems({ ...ok, secrets: ['s', 'zzz'] }, contract);
		expect(p).toHaveLength(1);
		expect(p[0]).toContain('secrets.zzz');
	});

	test('a required secret not passed is a problem', () => {
		const p = callProblems({ ...ok, secrets: [] }, contract);
		expect(p).toHaveLength(1);
		expect(p[0]).toContain('secrets.s');
	});

	test('secrets: inherit means secrets are not checked', () => {
		expect(callProblems({ ...ok, secrets: 'inherit' }, contract)).toEqual([]);
	});

	test('inherit does not cancel the check of with', () => {
		expect(callProblems({ ...ok, secrets: 'inherit', with: ['a', 'zzz'] }, contract)).toHaveLength(
			1,
		);
	});
});

describe('callsOf', () => {
	test.each(['.canon-engine', '.product'])(
		'an action from a checkout in %s is the same action of the repository',
		(dir) => {
			const text = `jobs:\n  a:\n    steps:\n      - uses: ./${dir}/.github/actions/setup\n`;
			expect(callsOf('f', text).map((c) => [c.target, c.ref])).toStrictEqual([
				['.github/actions/setup/action.yml', null],
			]);
		},
	);

	test('a workflow without jobs has no calls, a job without env has an empty environment', () => {
		expect(callsOf('f', 'name: x\n')).toStrictEqual([]);
		const text = 'jobs:\n  a:\n    steps:\n      - uses: ./.github/actions/setup\n';
		expect(callsOf('f', text).map((c) => c.env)).toStrictEqual([{}]);
	});

	test('finds jobs.*.uses and steps.*.uses of this repo of both kinds, skips third-party ones', () => {
		const text = [
			'jobs:',
			'  a:',
			'    uses: alxwlw/keepcanon/.github/workflows/check.yml@main',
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
			'      - uses: alxwlw/keepcanon/.github/actions/setup@v1',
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
	test('action: inputs from action.yml, no secrets', () => {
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

	test('a workflow without workflow_call is an error with the path, not an empty contract', () => {
		expect(() => contractOf('.github/workflows/ci.yml')).toThrow(
			'.github/workflows/ci.yml: no on.workflow_call',
		);
	});

	test.each<[string, Workflow['on']]>([
		['empty on:', null],
		['on without workflow_call', {}],
		['on as a string', 'workflow_call'],
	])('workflowCallOf: %s — null', (_name, on) => {
		expect(workflowCallOf(on)).toBeNull();
	});

	test('an action that does not exist is an error with the path, not an empty contract', () => {
		expect(() => contractOf('.github/actions/setpu/action.yml')).toThrow(
			'.github/actions/setpu/action.yml',
		);
	});
});
