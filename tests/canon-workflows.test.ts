// The shared publish and rollout workflows that a canon repository calls: the contract (inputs, secrets, permissions), the
// order of steps and the npm step of the canon-publish action. They take the code from a checkout of the same commit as the workflow itself.
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

type Step = {
	id?: string;
	if?: string;
	uses?: string;
	with?: Record<string, unknown>;
	env?: Record<string, string>;
	run?: string;
	shell?: string;
	'continue-on-error'?: unknown;
};
type Job = {
	needs?: string;
	if?: string;
	uses?: string;
	with?: Record<string, unknown>;
	secrets?: Record<string, unknown>;
	env?: Record<string, unknown>;
	permissions?: unknown;
	'runs-on'?: string;
	'timeout-minutes'?: number;
	steps?: Step[];
};
type Input = { type?: string; required?: boolean; default?: unknown; description?: string };
type Workflow = {
	name?: string;
	on?: Record<string, unknown> & {
		workflow_call?: {
			inputs?: Record<string, Input>;
			secrets?: Record<string, { required?: boolean }>;
		} | null;
	};
	permissions?: Record<string, string>;
	concurrency?: Record<string, unknown>;
	jobs?: Record<string, Job>;
};

const workflow = (file: string): Workflow =>
	parseYaml(readFileSync(join(ROOT, '.github/workflows', file), 'utf8')) as Workflow;

const ACTION_DIR = join(ROOT, '.github/actions/canon-publish');
const action = parseYaml(readFileSync(join(ACTION_DIR, 'action.yml'), 'utf8')) as {
	inputs?: unknown;
	runs: { using: string; steps: Step[] };
};

const RUNNER = "${{ vars.RUNNER_LABEL || 'ubuntu-latest' }}";

// Everything but the descriptions: those are free text.
function contractOf(wf: Workflow) {
	const call = wf.on?.workflow_call;
	return {
		on: Object.keys(wf.on ?? {}),
		inputs: Object.fromEntries(
			Object.entries(call?.inputs ?? {}).map(([name, spec]) => [
				name,
				Object.fromEntries(Object.entries(spec).filter(([key]) => key !== 'description')),
			]),
		),
		secrets: Object.fromEntries(
			Object.entries(call?.secrets ?? {}).map(([name, spec]) => [name, spec.required]),
		),
		permissions: wf.permissions,
		jobs: Object.fromEntries(
			Object.entries(wf.jobs ?? {}).map(([name, job]) => [
				name,
				{
					runsOn: job['runs-on'],
					timeout: job['timeout-minutes'],
					permissions: job.permissions,
					env: job.env,
				},
			]),
		),
	};
}

// Steps without names: order, inputs, environment and commands.
const stepsOf = (file: string): Step[] => Object.values(workflow(file).jobs ?? {})[0]?.steps ?? [];

const CHECKOUTS: Step[] = [
	{ uses: 'actions/checkout@v7' },
	{
		uses: 'actions/checkout@v7',
		with: {
			repository: '${{ fromJSON(toJSON(job)).workflow_repository }}',
			ref: '${{ fromJSON(toJSON(job)).workflow_sha }}',
			path: '.canon-engine',
			'persist-credentials': false,
		},
	},
];
const SETUP = './.canon-engine/.github/actions/setup';
const PUBLISH_ACTION = './.canon-engine/.github/actions/canon-publish';
const ROLLOUT_ENGINE = 'packages/engine/src/author-bin.mjs';
const ROLLOUT_RUN = `bun "$GITHUB_WORKSPACE/.canon-engine/${ROLLOUT_ENGINE}" rollout`;

const CANON_WORKFLOWS = [
	'canon-publish.yml',
	'canon-publish-registry.yml',
	'canon-rollout.yml',
] as const;

describe('contract of the shared canon workflows', () => {
	test('canon-publish.yml: no inputs or secrets, OIDC, GitHub runner only', () => {
		expect(contractOf(workflow('canon-publish.yml'))).toStrictEqual({
			on: ['workflow_call'],
			inputs: {},
			secrets: {},
			permissions: { contents: 'read', 'id-token': 'write' },
			jobs: {
				publish: {
					runsOn: 'ubuntu-latest',
					timeout: 30,
					permissions: undefined,
					env: undefined,
				},
			},
		});
	});

	test('canon-publish-registry.yml: registry and scope are required, the token is not', () => {
		expect(contractOf(workflow('canon-publish-registry.yml'))).toStrictEqual({
			on: ['workflow_call'],
			inputs: {
				registry: { type: 'string', required: true },
				'registry-scope': { type: 'string', required: true },
			},
			secrets: { 'registry-token': false },
			permissions: { contents: 'read', packages: 'write' },
			jobs: {
				publish: {
					runsOn: RUNNER,
					timeout: 30,
					permissions: undefined,
					env: { STACK_REGISTRY_TOKEN: '${{ secrets.registry-token || github.token }}' },
				},
			},
		});
	});

	test('canon-rollout.yml: version and app keys are required, the waves are empty strings', () => {
		expect(contractOf(workflow('canon-rollout.yml'))).toStrictEqual({
			on: ['workflow_call'],
			inputs: {
				version: { type: 'string', required: true },
				'wave-size': { type: 'string', default: '' },
				'wave-pause-minutes': { type: 'string', default: '' },
			},
			secrets: { 'app-id': true, 'app-private-key': true },
			permissions: { contents: 'read' },
			jobs: {
				rollout: {
					runsOn: RUNNER,
					timeout: 120,
					permissions: undefined,
					env: undefined,
				},
			},
		});
	});
});

describe('steps of the shared canon workflows', () => {
	test('canon-publish.yml: repository, engine of the same commit, setup without install, publish action', () => {
		expect(stepsOf('canon-publish.yml')).toStrictEqual([
			...CHECKOUTS,
			{ uses: SETUP, with: { install: false } },
			{ uses: PUBLISH_ACTION },
		]);
	});

	test('canon-publish-registry.yml: setup gets the registry and scope inputs', () => {
		expect(stepsOf('canon-publish-registry.yml')).toStrictEqual([
			...CHECKOUTS,
			{
				uses: SETUP,
				with: {
					install: false,
					registry: '${{ inputs.registry }}',
					'registry-scope': '${{ inputs.registry-scope }}',
				},
			},
			{ uses: PUBLISH_ACTION },
		]);
	});

	test('canon-rollout.yml: the rollout step passes exactly the version, app keys and waves', () => {
		expect(stepsOf('canon-rollout.yml')).toStrictEqual([
			...CHECKOUTS,
			{ uses: SETUP, with: { install: false } },
			{
				env: {
					VERSION: '${{ inputs.version }}',
					STACK_BOT_APP_ID: '${{ secrets.app-id }}',
					STACK_BOT_PRIVATE_KEY: '${{ secrets.app-private-key }}',
					ROLLOUT_WAVE_SIZE: '${{ inputs.wave-size }}',
					ROLLOUT_WAVE_PAUSE_MINUTES: '${{ inputs.wave-pause-minutes }}',
				},
				run: ROLLOUT_RUN,
			},
		]);
		expect(existsSync(join(ROOT, ROLLOUT_ENGINE))).toBe(true);
	});

	test('no job installs dependencies, fetches a package on the fly or takes code from v1', () => {
		const texts = [
			...CANON_WORKFLOWS.map((file) => JSON.stringify(workflow(file).jobs)),
			JSON.stringify(action.runs),
		];
		expect(texts).toHaveLength(4);
		for (const text of texts) {
			expect(text).not.toMatch(/pnpm (install|exec)|bunx|npx|alxwlw\/stack\//);
		}
	});
});

describe('action canon-publish', () => {
	const steps = action.runs.steps;

	test('composite without inputs; steps without conditions, so that a failure of one stops the next', () => {
		expect(action.runs.using).toBe('composite');
		expect(action.inputs).toBeUndefined();
		expect(steps).toHaveLength(3);
		for (const step of steps) {
			expect(step.if).toBeUndefined();
			expect(step['continue-on-error']).toBeUndefined();
		}
	});

	/**
	 * All steps of the action in order, as the runner runs them, up to the first failure, with stubs: `npm root -g` prints a
	 * directory with the npm CLI file, other npm calls are written to installs; `node` prints `version` on any call; `bun` writes
	 * its arguments and NPM to bun and exits with code `bunExit`.
	 */
	function runAction(version: string, bunExit = 0) {
		const dir = mkdtempSync(join(tmpdir(), 'canon-publish-'));
		const installsFile = join(dir, 'installs.log');
		const bunFile = join(dir, 'bun.log');
		const outputFile = join(dir, 'output');
		const cli = join(dir, 'g/npm/bin/npm-cli.js');
		mkdirSync(join(dir, 'g/npm/bin'), { recursive: true });
		writeFileSync(cli, '');
		writeFileSync(outputFile, '');
		const stubs: Record<string, string> = {
			npm: `if [ "$1" = root ]; then echo '${join(dir, 'g')}'; else echo "$*" >> '${installsFile}'; fi`,
			node: `echo '${version}'`,
			bun: `echo "$* NPM=\${NPM:-}" >> '${bunFile}'; exit ${bunExit}`,
		};
		for (const [name, body] of Object.entries(stubs)) {
			writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
			chmodSync(join(dir, name), 0o755);
		}
		const outputs: Record<string, string> = {};
		const expand = (value: string): string =>
			value
				.replaceAll('${{ github.action_path }}', ACTION_DIR)
				.replaceAll('${{ steps.npm.outputs.cli }}', outputs.cli ?? '');
		let status: number | null = 0;
		let out = '';
		for (const step of steps) {
			const env = Object.fromEntries(
				Object.entries(step.env ?? {}).map(([key, value]) => [key, expand(value)]),
			);
			const res = runStep(step, {
				env: {
					PATH: `${dir}:${process.env.PATH}`,
					GITHUB_OUTPUT: outputFile,
					GITHUB_REF_NAME: 'v1.2.3',
					...env,
				},
			});
			status = res.status;
			out += res.stdout + res.stderr;
			for (const line of readFileSync(outputFile, 'utf8').split('\n')) {
				const at = line.indexOf('=');
				if (step.id === 'npm' && at > 0) outputs[line.slice(0, at)] = line.slice(at + 1);
			}
			if (status !== 0) break;
		}
		const lines = (f: string): string[] =>
			existsSync(f) ? readFileSync(f, 'utf8').split('\n').slice(0, -1) : [];
		const result = { status, out, cli, installs: lines(installsFile), bun: lines(bunFile) };
		rmSync(dir, { recursive: true, force: true });
		return result;
	}

	const ENGINE = `${ACTION_DIR}/../../../packages/engine/src/author-bin.mjs`;

	// [output of npm --version, code, fragment of the output]
	const npmVersions: [string, number, string][] = [
		['10.9.2', 1, 'npm 10.9.2 < 11.5.1: OIDC trusted publishing will not work'],
		['11.5.0', 1, 'npm 11.5.0 < 11.5.1'],
		['11.5.1', 0, 'npm 11.5.1 ok'],
		['11.10.0', 0, 'npm 11.10.0 ok'],
		['12.0.0', 0, 'npm 12.0.0 ok'],
		['abc', 1, 'npm --version printed "abc", not a version'],
		['v11.6.0', 1, 'npm --version printed "v11.6.0", not a version'],
		['', 1, 'npm --version printed "", not a version'],
		['12', 1, 'npm --version printed "12", not a version'],
	];

	test.each(npmVersions)('npm "%s" — code %d, the output has "%s"', (version, status, message) => {
		const r = runAction(version);
		expect(r.status).toBe(status);
		expect(r.installs).toStrictEqual(['i -g npm@^11.5.1']);
		expect(r.out).toContain(message);
		if (status === 0) {
			// First the tag check, then the publish with the very npm that was checked; the engine lies next to the action.
			expect(r.bun).toStrictEqual([
				`${ENGINE} check-tag v1.2.3 NPM=`,
				`${ENGINE} publish NPM=${r.cli}`,
			]);
		} else {
			expect(r.bun).toStrictEqual([]);
		}
	});

	test('a check-tag failure stops the action before publishing', () => {
		const r = runAction('11.5.1', 1);
		expect(r.status).toBe(1);
		expect(r.bun).toStrictEqual([`${ENGINE} check-tag v1.2.3 NPM=`]);
	});

	test('both engine calls take one repository file, found from action_path', () => {
		const paths = steps.flatMap((step) =>
			step.env?.ENGINE === undefined
				? []
				: [step.env.ENGINE.replace('${{ github.action_path }}', ACTION_DIR)],
		);
		expect(paths).toStrictEqual([ENGINE, ENGINE]);
		expect(paths.map((path) => existsSync(path))).toStrictEqual([true, true]);
	});
});

describe('calling workflows of this repository', () => {
	test('publish.yml: name and tag as before, canon-publish.yml publishes after selftest, only it has the OIDC permission', () => {
		const wf = workflow('publish.yml');
		expect(wf.name).toBe('publish');
		expect(wf.on).toStrictEqual({ push: { tags: ['v[0-9]*.[0-9]*.[0-9]*'] } });
		// selftest runs code from node_modules: it has no permission for an npm token.
		expect(wf.permissions).toStrictEqual({ contents: 'read' });
		expect(Object.keys(wf.jobs ?? {})).toStrictEqual(['selftest', 'publish']);
		expect(wf.jobs?.selftest?.permissions).toBeUndefined();
		expect(wf.jobs?.publish).toStrictEqual({
			needs: 'selftest',
			permissions: { contents: 'read', 'id-token': 'write' },
			uses: './.github/workflows/canon-publish.yml',
		});
	});
});
