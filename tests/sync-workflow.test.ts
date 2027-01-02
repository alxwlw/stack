import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { runStep } from '../packages/engine/src/testkit-step.ts';

const ROOT = join(import.meta.dir, '..');

type SyncStep = {
	name?: string;
	uses?: string;
	id?: string;
	if?: string;
	run?: string;
	env?: Record<string, string>;
	'continue-on-error'?: unknown;
};
const syncJob = (
	parseYaml(readFileSync(join(ROOT, '.github', 'workflows', 'sync.yml'), 'utf8')) as {
		jobs?: Record<string, { steps?: SyncStep[]; 'continue-on-error'?: unknown }>;
	}
).jobs?.sync;
const syncSteps = syncJob?.steps;
const callIdx = syncSteps?.findIndex((s) => s.name === 'open the sync-PR') ?? -1;
const callStep = syncSteps?.[callIdx];

/** The call step with a bunx stub: arguments are written to a file line by line, the exit code is `exit`. */
function runCall(
	env: { INSTALL: string; BASE: string; PACKAGE?: string },
	exit = 0,
): { status: number | null; args: string[] } {
	const dir = mkdtempSync(join(tmpdir(), 'sync-call-'));
	const argsFile = join(dir, 'args');
	writeFileSync(
		join(dir, 'bunx'),
		`#!/usr/bin/env bash\nprintf '%s\\n' "$@" > '${argsFile}'\nexit ${exit}\n`,
	);
	chmodSync(join(dir, 'bunx'), 0o755);
	const res = runStep(callStep, {
		env: {
			...process.env,
			PATH: `${dir}:${process.env.PATH}`,
			VERSION: '1.2.3',
			PACKAGE: '@alxwlw/canon',
			GH_TOKEN: 't',
			STACK_APP_SLUG: 'app',
			...env,
		},
	});
	const args = existsSync(argsFile) ? readFileSync(argsFile, 'utf8').split('\n').slice(0, -1) : [];
	rmSync(dir, { recursive: true, force: true });
	return { status: res.status, args };
}

test('sync.yml: the app token, checkout, setup, the sync-pr call and nothing else', () => {
	expect(syncSteps).toHaveLength(4);
	expect(syncSteps?.map((s) => s.uses?.replace(/@.*$/, '') ?? s.name)).toStrictEqual([
		'actions/create-github-app-token',
		'actions/checkout',
		'alxwlw/keepcanon/.github/actions/setup',
		'open the sync-PR',
	]);
});

test('sync.yml: run holds no git, no gh, no reading of package.json and no registry wait of its own', () => {
	for (const s of (syncSteps ?? []).filter((x) => x.run !== undefined)) {
		expect(s.run).not.toMatch(/\b(git|gh|curl|node|sleep)\b/);
		expect(s.run).not.toContain('package.json');
	}
});

test('sync.yml: neither the job nor the steps swallow an error, there is no continue-on-error', () => {
	expect(syncJob).toBeDefined();
	expect(syncJob).not.toHaveProperty('continue-on-error');
	for (const s of syncSteps ?? []) expect(s).not.toHaveProperty('continue-on-error');
});

test('the call step: the environment holds package, version, base, install, the app token and slug', () => {
	expect(callStep?.env).toEqual({
		PACKAGE: '${{ inputs.package }}',
		VERSION: '${{ inputs.version }}',
		BASE: '${{ inputs.base }}',
		INSTALL: '${{ inputs.install }}',
		GH_TOKEN: '${{ steps.app-token.outputs.token }}',
		STACK_APP_SLUG: '${{ steps.app-token.outputs.app-slug }}',
	});
	expect(callStep?.if).toBeUndefined();
});

test('the call step: empty base and install true give bunx @alxwlw/canon@1.2.3 sync-pr --base=', () => {
	const r = runCall({ INSTALL: 'true', BASE: '' });
	expect(r.status).toBe(0);
	expect(r.args).toEqual(['@alxwlw/canon@1.2.3', 'sync-pr', '--base=']);
});

test('the call step: install false from an old canon file copy gives --no-install', () => {
	const r = runCall({ INSTALL: 'false', BASE: 'staging' });
	expect(r.args).toEqual(['@alxwlw/canon@1.2.3', 'sync-pr', '--base=staging', '--no-install']);
});

test.each(['@acme/canon', '@a/b; touch x'])(
	'the call step: package %s is passed to bunx as one argument',
	(pkg) => {
		const r = runCall({ INSTALL: 'true', BASE: 'main', PACKAGE: pkg });
		expect(r.status).toBe(0);
		expect(r.args).toStrictEqual([`${pkg}@1.2.3`, 'sync-pr', '--base=main']);
	},
);

test.each([1, 2])(
	'the call step: bunx exited with %i and the step exits with the same code',
	(code) => {
		expect(runCall({ INSTALL: 'true', BASE: '' }, code).status).toBe(code);
	},
);
