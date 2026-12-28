// Сверка вызова reusable workflow или action с договором цели: входы и секреты (callProblems) и права (excess). Одна на
// свои workflow, канон владельца и репозиторий, который пишет `stack-engine create`. Здесь же — свои workflow репозитория
// и вызовы в них.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';

// Файл reusable, если ключ workflow_call есть в любой из форм `on`: пустой `workflow_call:` (null), `{}`,
// строка `on: workflow_call`, список `on: [workflow_call]`. Проверка значения на null их теряет.
export function declaresWorkflowCall(on: unknown): boolean {
	if (typeof on === 'string') return on === 'workflow_call';
	if (Array.isArray(on)) return on.includes('workflow_call');
	return typeof on === 'object' && on !== null && Object.hasOwn(on, 'workflow_call');
}

export const WORKFLOWS = '.github/workflows/';
export const ACTIONS = '.github/actions/';

export type Call = {
	/** Корневой файл — путь от корня репо; канон-файл — `canon:<src из манифеста>` (dest у двух stack-check общий). */
	from: string;
	job: string;
	/** Индекс шага в `jobs.<job>.steps`; `null` у вызова reusable workflow. */
	step: number | null;
	/** Путь от корня репо к файлу контракта: `.github/workflows/<файл>.yml` или `.github/actions/<имя>/action.yml`. */
	target: string;
	/** `v1` у вызова по имени репо стека; `null` у локального `./`. */
	ref: string | null;
	with: string[];
	secrets: string[] | 'inherit';
	/** `jobs.<job>.env` job, в котором стоит вызов, или `{}`. */
	env: Record<string, unknown>;
};

export type Contract = {
	inputs: Record<string, { required?: boolean; default?: unknown }>;
	secrets: Record<string, { required?: boolean }>;
};

type ActionManifest = { inputs?: Contract['inputs'] };

export type Workflow = {
	on?: string | string[] | { workflow_call?: Partial<Contract> | null } | null;
	permissions?: Perms;
	concurrency?: unknown;
	jobs?: Record<
		string,
		{
			uses?: string;
			permissions?: Perms;
			concurrency?: unknown;
			'timeout-minutes'?: unknown;
			with?: Record<string, unknown>;
			env?: Record<string, unknown>;
			secrets?: Record<string, unknown> | string;
			steps?: { uses?: string; with?: Record<string, unknown> }[];
		}
	>;
};

const USES = /^(?:alxwlw\/stack\/|\.\/)\.github\/workflows\/([\w.-]+\.yml)(?:@(.+))?$/;
// `.canon-engine/` — чекаут движка в общих workflow канона (canon-workflows.test.ts держит их шаги), `.product/` —
// чекаут этого репозитория в джобе canon-contract (ci-contract.test.ts).
export const ACTION_USES =
	/^(?:alxwlw\/stack\/|\.\/(?:\.(?:canon-engine|product)\/)?)\.github\/actions\/([\w.-]+)(?:@(.+))?$/;

export function callsOf(from: string, text: string): Call[] {
	const wf = parseYaml(text) as Workflow;
	return Object.entries(wf.jobs ?? {}).flatMap(([job, j]) => {
		const calls: Call[] = [];
		const m = j.uses == null ? null : USES.exec(j.uses);
		if (m?.[1] != null) {
			calls.push({
				from,
				job,
				step: null,
				target: `${WORKFLOWS}${m[1]}`,
				ref: m[2] ?? null,
				with: Object.keys(j.with ?? {}),
				secrets: typeof j.secrets === 'string' ? 'inherit' : Object.keys(j.secrets ?? {}),
				env: j.env ?? {},
			});
		}
		for (const [step, s] of (j.steps ?? []).entries()) {
			const am = s.uses == null ? null : ACTION_USES.exec(s.uses);
			if (am?.[1] == null) continue;
			calls.push({
				from,
				job,
				step,
				target: `${ACTIONS}${am[1]}/action.yml`,
				ref: am[2] ?? null,
				with: Object.keys(s.with ?? {}),
				secrets: [],
				env: j.env ?? {},
			});
		}
		return calls;
	});
}

// Свои workflow репозитория: путь от корня → текст, по алфавиту.
export function ownWorkflows(): Map<string, string> {
	const paths = [...new Bun.Glob(`${WORKFLOWS}*.{yml,yaml}`).scanSync({ cwd: ROOT })].toSorted();
	return new Map(paths.map((p) => [p, readFileSync(join(ROOT, p), 'utf8')]));
}

export const ownCalls = (): Call[] => [...ownWorkflows()].flatMap(([p, text]) => callsOf(p, text));

// Разобранный свой workflow по имени файла; нет такого — пустой документ.
export const ownWorkflow = (name: string): Workflow =>
	parseYaml(ownWorkflows().get(`${WORKFLOWS}${name}`) ?? '') as Workflow;

export function workflowCallOf(on: Workflow['on']): Partial<Contract> | null {
	return on != null && typeof on === 'object' && !Array.isArray(on)
		? (on.workflow_call ?? null)
		: null;
}

export function contractOf(target: string): Contract {
	const text = readFileSync(join(ROOT, target), 'utf8');
	if (target.endsWith('/action.yml')) {
		return { inputs: (parseYaml(text) as ActionManifest).inputs ?? {}, secrets: {} };
	}
	const on = (parseYaml(text) as Workflow).on;
	// Цель без workflow_call нельзя звать вовсе: падаем, а не считаем контракт пустым.
	if (!declaresWorkflowCall(on)) throw new Error(`${target}: нет on.workflow_call`);
	const wc = workflowCallOf(on);
	return { inputs: wc?.inputs ?? {}, secrets: wc?.secrets ?? {} };
}

export function callProblems(call: Call, contract: Contract): string[] {
	const problems: string[] = [];
	for (const k of call.with) {
		if (!(k in contract.inputs)) problems.push(`with.${k}: у ${call.target} нет такого input`);
	}
	for (const [k, spec] of Object.entries(contract.inputs)) {
		// Обязательный input с default GitHub подставит сам.
		if (spec.required === true && spec.default === undefined && !call.with.includes(k)) {
			problems.push(`with.${k}: обязательный input не передан`);
		}
	}
	// `secrets: inherit` отдаёт все секреты вызывающего — сверять нечего.
	if (call.secrets !== 'inherit') {
		for (const k of call.secrets) {
			if (!(k in contract.secrets))
				problems.push(`secrets.${k}: у ${call.target} нет такого секрета`);
		}
		for (const [k, spec] of Object.entries(contract.secrets)) {
			if (spec.required === true && !call.secrets.includes(k)) {
				problems.push(`secrets.${k}: обязательный секрет не передан`);
			}
		}
	}
	return problems;
}

export type Perms = string | Record<string, string> | null | undefined;

// Уровни права: none < read < write; read-all и write-all раскрываются по списку прав GITHUB_TOKEN.
const LEVEL = { none: 0, read: 1, write: 2 } as const;
const SCOPES = [
	'actions',
	'attestations',
	'checks',
	'contents',
	'deployments',
	'discussions',
	'id-token',
	'issues',
	'models',
	'packages',
	'pages',
	'pull-requests',
	'security-events',
	'statuses',
];

function levels(p: Perms): Record<string, number> {
	if (p === 'read-all') return Object.fromEntries(SCOPES.map((s) => [s, LEVEL.read]));
	if (p === 'write-all') return Object.fromEntries(SCOPES.map((s) => [s, LEVEL.write]));
	if (p === null || p === undefined || typeof p === 'string') return {};
	return Object.fromEntries(
		Object.entries(p).map(([k, v]) => [
			k,
			Object.hasOwn(LEVEL, v) ? LEVEL[v as keyof typeof LEVEL] : Number.NaN,
		]),
	);
}

// Что вызываемый просит сверх потолка: по каждому праву запроса, у которого уровень выше.
export function excess(ceiling: Perms, request: Perms): string[] {
	const have = levels(ceiling);
	return Object.entries(levels(request))
		.filter(([scope, lvl]) => !(lvl <= (have[scope] ?? LEVEL.none)))
		.map(([scope]) => scope);
}

// Запросы вызываемого: верхние permissions и permissions каждого джоба.
export function permissionRequests(callee: string): Perms[] {
	const wf = parseYaml(readFileSync(join(ROOT, WORKFLOWS, callee), 'utf8')) as {
		permissions?: Perms;
		jobs: Record<string, { permissions?: Perms }>;
	};
	return [wf.permissions, ...Object.values(wf.jobs).map((j) => j.permissions)].filter(
		(p) => p !== undefined,
	);
}

export type CeilingCall = {
	from: string;
	job: string;
	callee: string;
	ceiling: Perms;
	callerGroups: string[];
};

// Имя группы concurrency: строка или поле group.
export function groupOf(concurrency: unknown): string[] {
	if (typeof concurrency === 'string') return [concurrency];
	if (
		typeof concurrency === 'object' &&
		concurrency !== null &&
		'group' in concurrency &&
		typeof concurrency.group === 'string'
	)
		return [concurrency.group];
	return [];
}

// Джобы с `uses:` своего reusable workflow: потолок прав и группы concurrency вызывающего.
export function ceilingCallsOf(from: string, text: string): CeilingCall[] {
	const wf = parseYaml(text) as Workflow;
	return Object.entries(wf.jobs ?? {}).flatMap(([job, j]) => {
		const m = j.uses === undefined ? null : USES.exec(j.uses);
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

// Вызов своего setup с registry без registry-token-var читает токен из переменной умолчания action: job обязан её
// нести. Вызовы передаёт тест workflow-calls; канон-файлы проверяет репозиторий канона.
export function expectRegistryTokenEnv(calls: readonly Call[]): void {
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
}
