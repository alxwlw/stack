// Checks a call of a reusable workflow or action against the contract of the target: inputs and secrets (callProblems) and
// permissions (excess). One for this repository's own workflows, the owner canon and the repository that
// `keepcanon create` writes. The repository's own workflows and the calls in them are here too.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';

// A file is reusable if the workflow_call key exists in any form of `on`: an empty `workflow_call:` (null), `{}`,
// the string `on: workflow_call`, the list `on: [workflow_call]`. A null check on the value loses them.
export function declaresWorkflowCall(on: unknown): boolean {
	if (typeof on === 'string') return on === 'workflow_call';
	if (Array.isArray(on)) return on.includes('workflow_call');
	return typeof on === 'object' && on !== null && Object.hasOwn(on, 'workflow_call');
}

export const WORKFLOWS = '.github/workflows/';
export const ACTIONS = '.github/actions/';

export type Call = {
	/** A root file is a path from the repo root; a canon file is `canon:<src from the manifest>` (the two stack-check files share a dest). */
	from: string;
	job: string;
	/** Index of the step in `jobs.<job>.steps`; `null` for a reusable workflow call. */
	step: number | null;
	/** Path from the repo root to the contract file: `.github/workflows/<file>.yml` or `.github/actions/<name>/action.yml`. */
	target: string;
	/** `v1` for a call by the name of this repository; `null` for a local `./`. */
	ref: string | null;
	with: string[];
	secrets: string[] | 'inherit';
	/** The `jobs.<job>.env` of the job holding the call, or `{}`. */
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

const USES = /^(?:alxwlw\/keepcanon\/|\.\/)\.github\/workflows\/([\w.-]+\.yml)(?:@(.+))?$/;
// `.canon-engine/` is the engine checkout in the shared canon workflows (canon-workflows.test.ts checks their steps), `.product/`
// is the checkout of this repository in the canon-contract job (ci-contract.test.ts).
export const ACTION_USES =
	/^(?:alxwlw\/keepcanon\/|\.\/(?:\.(?:canon-engine|product)\/)?)\.github\/actions\/([\w.-]+)(?:@(.+))?$/;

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

// Own workflows of the repository: path from the root → text, alphabetically.
export function ownWorkflows(): Map<string, string> {
	const paths = [...new Bun.Glob(`${WORKFLOWS}*.{yml,yaml}`).scanSync({ cwd: ROOT })].toSorted();
	return new Map(paths.map((p) => [p, readFileSync(join(ROOT, p), 'utf8')]));
}

export const ownCalls = (): Call[] => [...ownWorkflows()].flatMap(([p, text]) => callsOf(p, text));

// A parsed own workflow by file name; if there is none, an empty document.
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
	// A target without workflow_call cannot be called at all: fail instead of treating the contract as empty.
	if (!declaresWorkflowCall(on)) throw new Error(`${target}: no on.workflow_call`);
	const wc = workflowCallOf(on);
	return { inputs: wc?.inputs ?? {}, secrets: wc?.secrets ?? {} };
}

export function callProblems(call: Call, contract: Contract): string[] {
	const problems: string[] = [];
	for (const k of call.with) {
		if (!(k in contract.inputs)) problems.push(`with.${k}: ${call.target} has no such input`);
	}
	for (const [k, spec] of Object.entries(contract.inputs)) {
		// GitHub fills in a required input that has a default.
		if (spec.required === true && spec.default === undefined && !call.with.includes(k)) {
			problems.push(`with.${k}: a required input is not passed`);
		}
	}
	// `secrets: inherit` hands over all secrets of the caller: there is nothing to check.
	if (call.secrets !== 'inherit') {
		for (const k of call.secrets) {
			if (!(k in contract.secrets))
				problems.push(`secrets.${k}: ${call.target} has no such secret`);
		}
		for (const [k, spec] of Object.entries(contract.secrets)) {
			if (spec.required === true && !call.secrets.includes(k)) {
				problems.push(`secrets.${k}: a required secret is not passed`);
			}
		}
	}
	return problems;
}

export type Perms = string | Record<string, string> | null | undefined;

// Permission levels: none < read < write; read-all and write-all expand by the list of GITHUB_TOKEN permissions.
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

// What the callee asks beyond the ceiling: every requested permission whose level is higher.
export function excess(ceiling: Perms, request: Perms): string[] {
	const have = levels(ceiling);
	return Object.entries(levels(request))
		.filter(([scope, lvl]) => !(lvl <= (have[scope] ?? LEVEL.none)))
		.map(([scope]) => scope);
}

// Requests of the callee: the top-level permissions and the permissions of every job.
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

// The concurrency group name: a string or the group field.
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

// Jobs with `uses:` of a reusable workflow of this repository: the permission ceiling and the concurrency groups of the caller.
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
				// The ceiling of the callee is the permissions of the job with `uses:`, else the top-level ones of the caller.
				ceiling: j.permissions ?? wf.permissions,
				callerGroups: [...groupOf(wf.concurrency), ...groupOf(j.concurrency)],
			},
		];
	});
}

// A call of the setup action of this repository with registry but no registry-token-var reads the token from the default
// variable of the action: the job must carry it. The calls are passed by the workflow-calls test; canon files are
// checked by the canon repository.
export function expectRegistryTokenEnv(calls: readonly Call[]): void {
	const action = parseYaml(readFileSync(join(ROOT, `${ACTIONS}setup/action.yml`), 'utf8')) as {
		runs?: { steps?: { env?: Record<string, unknown> }[] };
	};
	const defaults = (action.runs?.steps ?? []).flatMap((s) =>
		s.env?.DEFAULT_TOKEN_VAR === undefined ? [] : [s.env.DEFAULT_TOKEN_VAR],
	);
	// The default is set in action.yml by exactly one step; the test keeps no copy of the name.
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
	// The default gets the secret that the workflow itself declares.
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
