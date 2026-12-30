import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { SYNC_PR_WAIT } from '../packages/engine/src/sync-pr.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

const ROOT = join(import.meta.dir, '..');

// The reusable workflow called by the canon file workflow-stack-check.yml of the canon package.
test('reusable check.yml: the gitleaks input is off by default and turns on the scan of the whole history', () => {
	const wf = parseYaml(readFileSync(join(ROOT, '.github', 'workflows', 'check.yml'), 'utf8')) as {
		on?: { workflow_call?: { inputs?: Record<string, { type?: string; default?: unknown }> } };
		jobs?: Record<
			string,
			{ steps?: { uses?: string; if?: string; run?: string; with?: Record<string, unknown> }[] }
		>;
	};
	const input = wf.on?.workflow_call?.inputs?.gitleaks;
	expect(input?.type).toBe('boolean');
	expect(input?.default).toBe(false);
	const steps = Object.values(wf.jobs ?? {}).flatMap((j) => j.steps ?? []);
	const scan = steps.find((s) => s.run?.includes('gitleaks git'));
	expect(scan?.if).toBe('inputs.gitleaks');
	const checkout = steps.find((s) => s.uses?.startsWith('actions/checkout@'));
	expect(checkout?.with?.['fetch-depth']).toBe("${{ inputs.gitleaks && '0' || '1' }}");
});

test('reusable check.yml: the history step is pull_request only, between checkout and setup, with exactly these inputs', () => {
	const wf = parseYaml(readFileSync(join(ROOT, '.github', 'workflows', 'check.yml'), 'utf8')) as {
		on?: { workflow_call?: { inputs?: Record<string, unknown> } };
		jobs?: Record<string, { steps?: { id?: string; uses?: string; if?: string; run?: string }[] }>;
	};
	expect(Object.keys(wf.on?.workflow_call?.inputs ?? {})).toStrictEqual([
		'install',
		'version',
		'gitleaks',
		'registry',
		'package',
		'command',
		'config',
		'registry-scope',
	]);
	const steps = Object.values(wf.jobs ?? {}).flatMap((j) => j.steps ?? []);
	const history = steps.find((s) => s.id === 'history');
	expect(history?.if).toBe("github.event_name == 'pull_request'");
	const at = steps.findIndex((s) => s.id === 'history');
	const checkout = steps.findIndex((s) => s.uses?.startsWith('actions/checkout@'));
	const setup = steps.findIndex((s) => s.uses?.startsWith('alxwlw/stack/.github/actions/setup@'));
	expect(checkout).toBeGreaterThanOrEqual(0);
	expect(at).toBeGreaterThan(checkout);
	expect(setup).toBeGreaterThan(at);
	expect(history?.run).not.toContain('${{');
});

// The reusable workflow called by the canon file workflow-renovate.yml of the canon package.
test('reusable renovate.yml: secrets are optional, the action is at a full version', () => {
	const wf = parseYaml(
		readFileSync(join(ROOT, '.github', 'workflows', 'renovate.yml'), 'utf8'),
	) as {
		on?: { workflow_call?: { secrets?: Record<string, { required?: boolean }> } };
		jobs?: Record<string, { steps?: { uses?: string; env?: Record<string, string> }[] }>;
	};
	const secrets = wf.on?.workflow_call?.secrets ?? {};
	// token stays declared but unused: caller files of former canon versions pass it.
	expect(Object.keys(secrets)).toStrictEqual([
		'app-id',
		'app-private-key',
		'registry-token',
		'token',
	]);
	for (const [name, secret] of Object.entries(secrets))
		expect({ name, required: secret.required }).toEqual({ name, required: false });
	const steps = Object.values(wf.jobs ?? {}).flatMap((j) => j.steps ?? []);
	const action = steps.find((s) => s.uses?.startsWith('renovatebot/github-action@'));
	// The action has no floating major tag: a full version is needed.
	expect(action?.uses).toMatch(/^renovatebot\/github-action@v\d+\.\d+\.\d+$/);
	expect(action?.env?.RENOVATE_REPOSITORIES).toBe('${{ github.repository }}');
});

test('reusable renovate.yml: only the GitHub App token, without a fallback PAT', () => {
	const wf = parseYaml(
		readFileSync(join(ROOT, '.github', 'workflows', 'renovate.yml'), 'utf8'),
	) as {
		jobs?: Record<
			string,
			{
				env?: Record<string, string>;
				steps?: {
					id?: string;
					uses?: string;
					if?: string;
					run?: string;
					with?: Record<string, string>;
					env?: Record<string, string>;
				}[];
			}
		>;
	};
	const job = Object.values(wf.jobs ?? {})[0];
	const steps = job?.steps ?? [];
	expect(job?.env?.APP_ID).toBe('${{ secrets.app-id }}');
	expect(job?.env?.APP_KEY).toBe('${{ secrets.app-private-key }}');
	const app = steps.find((s) => s.uses?.startsWith('actions/create-github-app-token@'));
	expect(app?.uses).toBe('actions/create-github-app-token@v3');
	expect(app?.id).toBe('app-token');
	expect(app?.if).toBeUndefined();
	expect(app?.with).toEqual({
		'app-id': '${{ secrets.app-id }}',
		'private-key': '${{ secrets.app-private-key }}',
		owner: '${{ github.repository_owner }}',
		repositories: '${{ github.event.repository.name }}',
	});
	const action = steps.find((s) => s.uses?.startsWith('renovatebot/github-action@'));
	expect(action?.with?.token).toBe('${{ steps.app-token.outputs.token }}');
	// There is no fallback PAT anywhere in the file: no secrets.token in expressions, no forced switch-off of auto-merge.
	const text = readFileSync(join(ROOT, '.github', 'workflows', 'renovate.yml'), 'utf8');
	expect(text).not.toContain('secrets.token');
	expect(text).not.toContain('RENOVATE_FORCE');
	expect(job?.env?.PAT).toBeUndefined();
	// The check step is executed: it fails when app-id or the key is missing.
	const guard = steps.findIndex((s) => s.run?.includes('exit 1'));
	expect(guard).toBeGreaterThanOrEqual(0);
	expect(guard).toBeLessThan(steps.findIndex((s) => s.id === 'app-token'));
	const run = (appId: string, appKey: string) => {
		const r = runStep(steps[guard], {
			env: { PATH: process.env.PATH ?? '', APP_ID: appId, APP_KEY: appKey },
		});
		return { rc: r.status, out: r.stdout };
	};
	const refused = {
		rc: 1,
		out: '::error::no app-id or app-private-key (RENOVATE_APP_ID, RENOVATE_APP_PRIVATE_KEY): Renovate runs only as the GitHub App\n',
	};
	expect(run('x', 'k')).toStrictEqual({ rc: 0, out: '' });
	expect(run('x', '')).toStrictEqual(refused);
	expect(run('', 'k')).toStrictEqual(refused);
	expect(run('', '')).toStrictEqual(refused);
	// Former PRs and the Dependency Dashboard were opened under the PAT: they stay managed by the App bot.
	expect(action?.env?.RENOVATE_IGNORE_PR_AUTHOR).toBe('true');
	// Branch commits made under the former PAT carry the default author; without this the App bot treats them as a foreign edit.
	expect(action?.env?.RENOVATE_GIT_IGNORED_AUTHORS).toBe('renovate@whitesourcesoftware.com');
});

type RegistryWf = {
	on?: {
		workflow_call?: {
			inputs?: Record<string, unknown>;
			secrets?: Record<string, { required?: boolean }>;
		};
	};
	jobs?: Record<
		string,
		{
			env?: Record<string, string>;
			steps?: { uses?: string; with?: Record<string, unknown>; env?: Record<string, string> }[];
		}
	>;
};
const readWf = (name: string) =>
	parseYaml(readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8')) as RegistryWf;

test.each(['check.yml', 'sync.yml', 'renovate.yml', 'gates.yml', 'renovate-post-sync.yml'])(
	'%s: the registry input with default "" and the optional secret registry-token',
	(name) => {
		const call = readWf(name).on?.workflow_call;
		expect(call?.inputs?.registry).toMatchObject({ type: 'string', default: '' });
		expect(call?.inputs?.registry).toHaveProperty('description');
		expect(call?.secrets?.['registry-token']?.required).toBe(false);
	},
);

test('renovate.yml: the private registry host rule only with a non-empty registry', () => {
	const job = Object.values(readWf('renovate.yml').jobs ?? {})[0];
	const action = job?.steps?.find((s) => s.uses?.startsWith('renovatebot/github-action@'));
	const rules = action?.env?.RENOVATE_HOST_RULES ?? '';
	expect(rules).toContain("inputs.registry != ''");
	// format('<template>', host, token): the order of arguments matters, the template is executed as GitHub does it.
	const m = /format\('(.*)', inputs\.registry, secrets\.registry-token\)/.exec(rules);
	expect(m).not.toBeNull();
	const args = ['npm.example.com', 't'];
	const rendered = (m?.[1] ?? '').replace(/\{\{|\}\}|\{(\d+)\}|[{}]/g, (tok, n?: string) => {
		if (tok === '{{') return '{';
		if (tok === '}}') return '}';
		if (n === undefined) throw new Error(`unescaped brace in format: ${tok}`);
		return args[Number(n)] ?? 'MISSING';
	});
	expect(JSON.parse(rendered)).toEqual([
		{ matchHost: 'npm.example.com', hostType: 'npm', token: 't' },
	]);
	expect(rules).toMatch(/\|\| '\[\]' \}\}$/);
});

type CanonStep = {
	name?: string;
	uses?: string;
	id?: string;
	if?: string;
	run?: string;
	env?: Record<string, string>;
	with?: Record<string, unknown>;
};
type CanonWf = {
	on: { workflow_call: { inputs: Record<string, { type?: string; default?: unknown }> } };
	jobs: Record<string, { steps: CanonStep[] }>;
};
const canonWf = (name: string) =>
	parseYaml(readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8')) as CanonWf;
const checkSteps = () => Object.values(canonWf('check.yml').jobs).flatMap((j) => j.steps);

// Copies of canon files before 1.29.0 pass no package, command or config: the owner defaults live until v2.
test.each([
	['check.yml', 'package', '@alxwlw/canon'],
	['check.yml', 'command', 'stack'],
	['check.yml', 'config', '.stack.jsonc'],
	['check.yml', 'registry-scope', ''],
	['sync.yml', 'package', '@alxwlw/canon'],
	['sync.yml', 'registry-scope', ''],
	['renovate-post-sync.yml', 'command', 'stack'],
	['renovate-post-sync.yml', 'registry-scope', ''],
])('%s: input %s is a string with default "%s"', (file, input, value) => {
	const declared = canonWf(file).on.workflow_call.inputs[input];
	expect(declared).toMatchObject({ type: 'string', default: value });
	expect(declared).toHaveProperty('description');
});

test.each(['check.yml', 'sync.yml', 'renovate-post-sync.yml'])(
	'%s: setup gets the registry-scope of the workflow itself, run holds no expressions',
	(file) => {
		const steps = Object.values(canonWf(file).jobs).flatMap((j) => j.steps);
		const setup = steps.filter((s) => s.uses?.startsWith('alxwlw/stack/.github/actions/setup@'));
		expect(setup.map((s) => s.with?.['registry-scope'])).toStrictEqual([
			'${{ inputs.registry-scope }}',
		]);
		for (const s of steps) expect(s.run ?? '').not.toContain('${{');
	},
);

/** The check step with stubs of pnpm and bunx: what was called and with which arguments, one line per argument. */
function runCheck(cond: string, env: Record<string, string>): string[] {
	const dir = mkdtempSync(join(tmpdir(), 'check-call-'));
	const argsFile = join(dir, 'args');
	for (const bin of ['pnpm', 'bunx']) {
		writeFileSync(
			join(dir, bin),
			`#!/usr/bin/env bash\nprintf '%s\\n' ${bin} "$@" > '${argsFile}'\n`,
		);
		chmodSync(join(dir, bin), 0o755);
	}
	const res = runStep(
		checkSteps().find((s) => s.if === cond),
		{ cwd: dir, env: { PATH: `${dir}:${process.env.PATH}`, ...env } },
	);
	const args = existsSync(argsFile) ? readFileSync(argsFile, 'utf8').split('\n').slice(0, -1) : [];
	const touched = existsSync(join(dir, 'x'));
	rmSync(dir, { recursive: true, force: true });
	expect({ status: res.status, touched }).toStrictEqual({ status: 0, touched: false });
	return args;
}

test('check.yml: input values reach the check steps only through env', () => {
	const env = (cond: string) => checkSteps().find((s) => s.if === cond)?.env;
	expect(env('inputs.install')).toStrictEqual({ COMMAND: '${{ inputs.command }}' });
	expect(env('${{ !inputs.install }}')).toStrictEqual({
		PACKAGE: '${{ inputs.package }}',
		VERSION: '${{ inputs.version }}',
	});
});

test.each(['stack', 'acme', 'a b; touch x'])(
	'check.yml: with pnpm it runs pnpm exec %s check',
	(command) => {
		expect(runCheck('inputs.install', { COMMAND: command })).toStrictEqual([
			'pnpm',
			'exec',
			command,
			'check',
		]);
	},
);

test.each(['@alxwlw/canon', '@acme/canon', '@a/b; touch x'])(
	'check.yml: without pnpm it runs bunx %s@1.2.3 check, the package as one argument',
	(pkg) => {
		expect(runCheck('${{ !inputs.install }}', { PACKAGE: pkg, VERSION: '1.2.3' })).toStrictEqual([
			'bunx',
			`${pkg}@1.2.3`,
			'check',
		]);
	},
);

// Without a name the runner calls a step by the first line of run: a consumer on the defaults keeps the former step names.
test('check.yml: the names of the check and history steps stay the same on the defaults', () => {
	const inputs = canonWf('check.yml').on.workflow_call.inputs;
	const shown = (s: CanonStep | undefined) =>
		s?.name?.replace(/\$\{\{ inputs\.([\w-]+) \}\}/g, (_, n: string) => String(inputs[n]?.default));
	const steps = checkSteps();
	expect([
		shown(steps.find((s) => s.id === 'history')),
		shown(steps.find((s) => s.if === 'inputs.install')),
		shown(steps.find((s) => s.if === '${{ !inputs.install }}')),
	]).toStrictEqual([
		`Run if grep -qE '"(repo-rules|guardrails)"' .stack.jsonc 2>/dev/null && [ "$(git rev-parse --is-shallow-repository)" = true ]; then`,
		'Run pnpm exec stack check',
		'Run bunx "@alxwlw/canon@$VERSION" check',
	]);
});

describe('syncPr', () => {
	test.each([
		['release.md', /`stack sync-pr` waits \((\d+) attempts, (\d+) s apart\)/],
		['cli.md', /(\d+) attempts (\d+) seconds apart/],
	])('SYNC_PR_WAIT matches docs/%s', (file, pattern) => {
		const m = pattern.exec(readFileSync(join(ROOT, 'docs', file), 'utf8'));
		expect(m).not.toBeNull();
		expect(SYNC_PR_WAIT).toEqual({
			attempts: Number(m?.[1]),
			intervalMs: Number(m?.[2]) * 1000,
		});
	});
});
