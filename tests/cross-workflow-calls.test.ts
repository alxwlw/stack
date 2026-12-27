import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { syncWorkflow } from '../packages/engine/src/names.ts';
import { dispatchRequest } from '../packages/engine/src/rollout.ts';
import { ROOT } from '../packages/engine/src/testkit.ts';
import { canonFile, OWNER_SOURCE } from '../packages/stack/src/testkit-owner.ts';
import {
	type Call,
	callProblems,
	callsOf,
	type Contract,
	contractOf,
	excess,
	expectRegistryTokenEnv,
	ownCalls,
	ownWorkflow as ownWf,
	ownWorkflows,
	permissionRequests,
	type Perms,
	type Workflow,
	WORKFLOWS,
} from './testkit-calls.ts';

// Канон владельца против workflow стека. Вызов reusable workflow из канон-файла должен укладываться в
// on.workflow_call цели: иначе у потребителя workflow падает при запуске. Правило гигиены видит один файл, а
// согласованность вызывающего и вызываемого не видит ни оно, ни actionlint: право, которого вызывающий не даёт,
// делает workflow недействительным целиком («Error calling workflow … is requesting …»), а равные группы
// concurrency — тупик или отмену вызывающего (probe-4, §1, §2).

const rootCalls = ownCalls();
const canonEntries = OWNER_SOURCE.entries.filter((e) => e.dest.startsWith(WORKFLOWS));
const canonCalls = canonEntries.flatMap((e) => callsOf(`canon:${e.src}`, e.content));
const calls = [...rootCalls, ...canonCalls];

type CeilingCall = {
	from: string;
	job: string;
	callee: string;
	ceiling: Perms;
	callerGroups: string[];
};

const CALL = /^(?:alxwlw\/stack\/|\.\/)\.github\/workflows\/([\w.-]+\.yml)(?:@.+)?$/;

function groupOf(c: unknown): string[] {
	if (typeof c === 'string') return [c];
	if (typeof c === 'object' && c !== null && 'group' in c && typeof c.group === 'string')
		return [c.group];
	return [];
}

function ceilingCallsOf(from: string, text: string): CeilingCall[] {
	const wf = parseYaml(text) as Workflow;
	return Object.entries(wf.jobs ?? {}).flatMap(([job, j]) => {
		const m = j.uses === undefined ? null : CALL.exec(j.uses);
		if (m?.[1] === undefined) return [];
		return [
			{
				from,
				job,
				callee: m[1],
				// Потолок вызываемого — permissions джоба с `uses:`, иначе верхние вызывающего.
				ceiling: j.permissions ?? wf.permissions,
				callerGroups: [...groupOf(wf.concurrency), ...groupOf(j.concurrency)],
			},
		];
	});
}

const own = ownWorkflows();
const ceilingCalls = [
	...[...own].flatMap(([p, t]) => ceilingCallsOf(p, t)),
	...canonEntries.flatMap((e) => ceilingCallsOf(`canon:${e.src}`, e.content)),
];

function calleeGroups(callee: string): string[] {
	const wf = ownWf(callee);
	return [
		...groupOf(wf.concurrency),
		...Object.values(wf.jobs ?? {}).flatMap((j) => groupOf(j.concurrency)),
	];
}

test('обход находит вызовы reusable workflow и своего action', () => {
	expect(calls.length).toBeGreaterThanOrEqual(5);
	const pairs = calls.map((c) => [c.from, c.target]);
	for (const pair of [
		['canon:files/workflow-renovate.yml', '.github/workflows/renovate.yml'],
		['canon:files/workflow-renovate-post-sync.yml', '.github/workflows/renovate-post-sync.yml'],
		['.github/workflows/renovate-post-sync.yml', '.github/actions/setup/action.yml'],
		['canon:files/workflow-stack-sync.yml', '.github/workflows/sync.yml'],
		['canon:files/workflow-stack-check.yml', '.github/workflows/check.yml'],
		['canon:files/workflow-stack-check-infra.yml', '.github/workflows/check.yml'],
		['.github/workflows/renovate-self.yml', '.github/workflows/renovate.yml'],
		['.github/workflows/check.yml', '.github/actions/setup/action.yml'],
		['.github/workflows/sync.yml', '.github/actions/setup/action.yml'],
		['.github/workflows/gates.yml', '.github/actions/setup/action.yml'],
		['.github/workflows/ci.yml', '.github/actions/setup/action.yml'],
		['.github/workflows/publish.yml', '.github/actions/setup/action.yml'],
		['.github/workflows/publish.yml', '.github/workflows/canon-publish.yml'],
		['.github/workflows/rollout.yml', '.github/workflows/canon-rollout.yml'],
		['.github/workflows/canon-publish.yml', '.github/actions/setup/action.yml'],
		['.github/workflows/canon-publish.yml', '.github/actions/canon-publish/action.yml'],
		['.github/workflows/canon-publish-registry.yml', '.github/actions/setup/action.yml'],
		['.github/workflows/canon-publish-registry.yml', '.github/actions/canon-publish/action.yml'],
		['.github/workflows/canon-rollout.yml', '.github/actions/setup/action.yml'],
	]) {
		expect(pairs).toContainEqual(pair);
	}
	// Пол: вызовы своих action из шагов, что уже стоят (ci 13, три canon-* 5, check, gates, publish, renovate-post-sync и
	// sync по одному); новые его только поднимают.
	expect(calls.filter((c) => c.step !== null).length).toBeGreaterThanOrEqual(23);
});

describe('вызовы в рамках контракта цели', () => {
	test.each(
		canonCalls.map(
			(c) =>
				[`${c.from}#${c.job}${c.step === null ? '' : `[${c.step}]`} → ${c.target}`, c] as const,
		),
	)('%s', (_name, call) => {
		expect(callProblems(call, contractOf(call.target))).toEqual([]);
	});
});

test('канон-файлы зовут reusable workflow стека на @v1', () => {
	expect(canonCalls.length).toBeGreaterThan(0);
	for (const c of canonCalls)
		expect({ from: c.from, ref: c.ref }).toEqual({ from: c.from, ref: 'v1' });
});

test('свой setup с registry без registry-token-var: и у канон-файлов job несёт переменную умолчания action', () => {
	expectRegistryTokenEnv(calls);
});

test('проводка канон-файлов: токен Renovate и базовая ветка sync', () => {
	const job = (src: string, name: string) =>
		(parseYaml(canonEntries.find((e) => e.src === src)?.content ?? '') as Workflow).jobs?.[name];
	// Без token: Renovate идёт только под GitHub App, PAT владельца в вызов не передаётся.
	expect(job('files/workflow-renovate.yml', 'renovate')?.secrets).toEqual({
		'app-id': '${{ secrets.RENOVATE_APP_ID }}',
		'app-private-key': '${{ secrets.RENOVATE_APP_PRIVATE_KEY }}',
		'registry-token': '${{ secrets.STACK_REGISTRY_TOKEN }}',
	});
	const self = (
		parseYaml(readFileSync(join(ROOT, WORKFLOWS, 'renovate-self.yml'), 'utf8')) as Workflow
	).jobs?.renovate;
	expect(self?.secrets).toEqual({
		'app-id': '${{ secrets.RENOVATE_APP_ID }}',
		'app-private-key': '${{ secrets.RENOVATE_APP_PRIVATE_KEY }}',
	});
	for (const [src, name] of [
		['files/workflow-stack-check.yml', 'check'],
		['files/workflow-stack-sync.yml', 'sync'],
		['files/workflow-renovate.yml', 'renovate'],
	] as const) {
		expect(job(src, name)?.with?.registry).toBe("${{ vars.STACK_REGISTRY || '' }}");
	}
	for (const [src, name] of [
		['files/workflow-stack-check.yml', 'check'],
		['files/workflow-stack-sync.yml', 'sync'],
	] as const) {
		expect(job(src, name)?.secrets).toMatchObject({
			'registry-token': '${{ secrets.STACK_REGISTRY_TOKEN }}',
		});
	}
	expect(job('files/workflow-stack-sync.yml', 'sync')?.with?.base).toBe(
		"${{ vars.STACK_SYNC_BASE || '' }}",
	);
	expect(Object.keys(job('files/workflow-stack-sync.yml', 'sync')?.with ?? {}).toSorted()).toEqual([
		'base',
		'registry',
		'version',
	]);
});

// rollout шлёт workflow_dispatch каждому потребителю, какой бы у него ни был Profile: канон-файл с этим именем
// есть в каждом Profile, и тело dispatch укладывается в его on.workflow_dispatch.inputs — иначе GitHub отвечает 422.
describe('dispatch из packages/engine/src/rollout.ts в рамках workflow_dispatch канон-файла', () => {
	test.each([...OWNER_SOURCE.settings.profiles])('%s', (profile) => {
		const dest = `${WORKFLOWS}${syncWorkflow(OWNER_SOURCE.settings.command)}`;
		const text = canonFile(dest, profile);
		const wd = (
			parseYaml(text) as {
				on?: { workflow_dispatch?: { inputs?: Contract['inputs'] } | null };
			}
		).on?.workflow_dispatch;
		if (wd == null) throw new Error(`${dest} (${profile}): нет on.workflow_dispatch`);
		const contract: Contract = { inputs: wd.inputs ?? {}, secrets: {} };
		const call: Call = {
			from: 'packages/engine/src/rollout.ts',
			job: 'dispatch',
			step: null,
			target: dest,
			ref: null,
			with: Object.keys(dispatchRequest('1.2.3', 'main').inputs),
			secrets: [],
			env: {},
		};
		expect(callProblems(call, contract)).toStrictEqual([]);
	});
});

describe('права вызываемого reusable не шире прав вызывающего', () => {
	test('вызовов не меньше шести: пять канонных и renovate-self.yml', () => {
		expect(ceilingCalls.length).toBeGreaterThanOrEqual(6);
		expect(
			ceilingCalls
				.map((c) => `${c.from} → ${c.callee}`)
				.filter((s) => s.includes('renovate-self.yml')),
		).toEqual(['.github/workflows/renovate-self.yml → renovate.yml']);
	});
	test.each(ceilingCalls.map((c) => [`${c.from}#${c.job} → ${c.callee}`, c] as const))(
		'%s',
		(_name, call) => {
			// Без потолка (нет ни прав джоба, ни верхних) тест не проверяет ничего.
			expect(call.ceiling).not.toBeUndefined();
			for (const request of permissionRequests(call.callee)) {
				expect(excess(call.ceiling, request)).toEqual([]);
			}
		},
	);
});

test.each(ceilingCalls.map((c) => [`${c.from}#${c.job} → ${c.callee}`, c] as const))(
	'группа concurrency вызывающего не совпадает с группами вызываемого: %s',
	(_name, call) => {
		const callee = calleeGroups(call.callee).map((g) => g.toLowerCase());
		expect(call.callerGroups.length).toBeGreaterThan(0);
		for (const g of call.callerGroups) expect(callee).not.toContain(g.toLowerCase());
	},
);

describe('у джоба с uses: нет timeout-minutes', () => {
	const files = [...own, ...canonEntries.map((e) => [`canon:${e.src}`, e.content] as const)];
	test('есть что проверять', () => {
		const usesJobs = files.flatMap(([, text]) =>
			Object.values((parseYaml(text) as Workflow).jobs ?? {}).filter((j) => j.uses !== undefined),
		);
		expect(usesJobs.length).toBeGreaterThanOrEqual(6);
	});
	test.each(files.map(([p, t]) => [p, t] as const))('%s', (_p, text) => {
		for (const j of Object.values((parseYaml(text) as Workflow).jobs ?? {})) {
			if (j.uses !== undefined) expect(j['timeout-minutes']).toBeUndefined();
		}
	});
});
