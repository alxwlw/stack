// The shared publish, rollout and GitHub Release workflows that a canon repository calls: the contract (inputs, secrets, permissions), the
// order of steps and the npm step of the canon-publish action. They take the code from a checkout of the same commit as the workflow itself.
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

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
	'canon-github-release.yml',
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

	test('canon-github-release.yml: the tag is required, no secrets, only contents is written', () => {
		expect(contractOf(workflow('canon-github-release.yml'))).toStrictEqual({
			on: ['workflow_call'],
			inputs: { tag: { type: 'string', required: true } },
			secrets: {},
			permissions: { contents: 'write' },
			jobs: {
				release: {
					runsOn: RUNNER,
					timeout: 10,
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

	test('canon-github-release.yml: the tag, the engine of the same commit, the notes, the release', () => {
		expect(stepsOf('canon-github-release.yml')).toStrictEqual([
			{
				uses: 'actions/checkout@v7',
				with: { ref: 'refs/tags/${{ inputs.tag }}', 'persist-credentials': false },
			},
			CHECKOUTS[1] as Step,
			{ uses: SETUP, with: { install: false } },
			{
				env: { TAG: '${{ inputs.tag }}' },
				run: `bun "$GITHUB_WORKSPACE/.canon-engine/${ROLLOUT_ENGINE}" release-notes "$TAG" > "$RUNNER_TEMP/release-notes.md"`,
			},
			{
				env: {
					GH_TOKEN: '${{ github.token }}',
					GH_REPO: '${{ github.repository }}',
					TAG: '${{ inputs.tag }}',
				},
				// The script itself is run by the tests below.
				run: expect.any(String),
			},
		]);
	});

	test('no job installs dependencies, fetches a package on the fly or takes code from v1', () => {
		const texts = [
			...CANON_WORKFLOWS.map((file) => JSON.stringify(workflow(file).jobs)),
			JSON.stringify(action.runs),
		];
		expect(texts).toHaveLength(5);
		for (const text of texts) {
			expect(text).not.toMatch(/pnpm (install|exec)|bunx|npx|alxwlw\/stack\//);
		}
	});
});

describe('canon-github-release.yml: the steps run', () => {
	const [, , , notesStep, releaseStep] = stepsOf('canon-github-release.yml');

	// `gh` writes one line per call, arguments closed by `|`, answers with the given codes and lists `released`.
	function runRelease(
		codes: { view: number; create: number; list?: number },
		released: string[] = [],
		tag = 'v1.2.3',
	) {
		const dir = mkdtempSync(join(tmpdir(), 'canon-release-'));
		const log = join(dir, 'gh.log');
		writeFileSync(
			join(dir, 'gh'),
			`#!/usr/bin/env bash
{ printf '%s|' "$@"; echo; } >> '${log}'
case "$2" in
view) exit ${codes.view} ;;
create) exit ${codes.create} ;;
list) printf '%s' '${released.map((name) => `${name}\n`).join('')}'; exit ${codes.list ?? 0} ;;
esac
`,
		);
		chmodSync(join(dir, 'gh'), 0o755);
		const res = runStep(releaseStep, {
			env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, TAG: tag },
		});
		const calls = readFileSync(log, 'utf8').split('\n').slice(0, -1);
		rmSync(dir, { recursive: true, force: true });
		const text = `--title|${tag}|--notes-file|${dir}/release-notes.md|--verify-tag|`;
		return { status: res.status, calls, text };
	}

	const VIEW = 'release|view|v1.2.3|--json|tagName|';
	const LIST =
		'release|list|--exclude-drafts|--exclude-pre-releases|--limit|1000|--json|tagName|--jq|.[].tagName|';

	test('no release of the tag: it is created, only over an existing tag', () => {
		const r = runRelease({ view: 1, create: 0 });
		expect(r.status).toBe(0);
		expect(r.calls).toStrictEqual([VIEW, LIST, `release|create|v1.2.3|${r.text}`]);
	});

	test('a release of the tag exists: its title and text are rewritten', () => {
		const r = runRelease({ view: 0, create: 1 });
		expect(r.status).toBe(0);
		expect(r.calls).toStrictEqual([VIEW, `release|edit|v1.2.3|${r.text}`]);
	});

	test('a failure of `gh release create` fails the step', () => {
		const r = runRelease({ view: 1, create: 1 });
		expect(r.status).toBe(1);
		expect(r.calls).toStrictEqual([VIEW, LIST, `release|create|v1.2.3|${r.text}`]);
	});

	// [case, tag, published releases, whether the new release must leave the mark "Latest" where it is]
	const marks: [string, string, string[], boolean][] = [
		['a newer release is published', 'v1.2.3', ['v1.2.2', 'v1.3.0', 'v1.0.0'], true],
		['only older releases', 'v1.2.3', ['v1.2.2', 'v1.0.0'], false],
		['no release at all', 'v1.2.3', [], false],
		['v1.10.0 is newer than v1.9.0', 'v1.9.0', ['v1.10.0'], true],
		['v1.9.0 is older than v1.10.0', 'v1.10.0', ['v1.9.0'], false],
		['a newer name without v', 'v1.2.3', ['1.3.0'], true],
		['an equal version without v', 'v1.2.3', ['1.2.3'], false],
		[
			'names that are not versions',
			'v1.2.3',
			['v2', 'nightly', 'v9.0.0-rc.1', '@acme/app@9.9.9', 'app-v9.9.9'],
			false,
		],
	];

	test.each(marks)('%s', (_case, tag, released, older) => {
		const r = runRelease({ view: 1, create: 0 }, released, tag);
		expect(r.status).toBe(0);
		expect(r.calls).toStrictEqual([
			`release|view|${tag}|--json|tagName|`,
			LIST,
			`release|create|${tag}|${r.text}${older ? '--latest=false|' : ''}`,
		]);
	});

	test('a failure of `gh release list` fails the step, and no release is created', () => {
		const r = runRelease({ view: 1, create: 0, list: 1 });
		expect(r.status).toBe(1);
		expect(r.calls).toStrictEqual([VIEW, LIST]);
	});

	// The real engine over the changelogs of this repository, found the way the job finds it.
	function runNotes(tag: string) {
		const workspace = mkdtempSync(join(tmpdir(), 'canon-release-'));
		symlinkSync(ROOT, join(workspace, '.canon-engine'));
		const res = runStep(notesStep, {
			env: {
				PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
				GITHUB_WORKSPACE: workspace,
				RUNNER_TEMP: workspace,
				TAG: tag,
			},
			cwd: ROOT,
		});
		const notes = readFileSync(join(workspace, 'release-notes.md'), 'utf8');
		rmSync(workspace, { recursive: true, force: true });
		return { status: res.status, stderr: res.stderr, notes };
	}

	test('the notes of a released version go into the file', () => {
		const r = runNotes('v1.29.0');
		expect({ status: r.status, stderr: r.stderr }).toStrictEqual({ status: 0, stderr: '' });
		expect(r.notes).toStartWith('## @alxwlw/stack-engine\n\n### Minor Changes\n');
	});

	test('the floating tag v1 fails the step', () => {
		const r = runNotes('v1');
		expect(r.status).toBe(1);
		expect(r.stderr).toContain('not a version tag');
		expect(r.notes).toBe('');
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

	test('github-release.yml: after a publish of a tag, or by hand, only the called job may write', () => {
		const rollout = parseYaml(
			readFileSync(
				join(ROOT, 'packages/engine/template/common/_github/workflows/rollout.yml'),
				'utf8',
			),
		) as Workflow;
		const released = rollout.jobs?.dispatch?.if;
		expect(released).toContain("github.event.workflow_run.event == 'push'");
		const tag = '${{ inputs.tag || github.event.workflow_run.head_branch }}';
		expect(workflow('github-release.yml')).toStrictEqual({
			name: 'github-release',
			on: {
				workflow_run: { workflows: ['publish'], types: ['completed'] },
				workflow_dispatch: {
					inputs: { tag: { description: expect.any(String), type: 'string', required: true } },
				},
			},
			permissions: { contents: 'read' },
			concurrency: {
				group: '${{ github.workflow }}-' + tag,
				'cancel-in-progress': false,
			},
			jobs: {
				release: {
					if: released as string,
					permissions: { contents: 'write' },
					uses: './.github/workflows/canon-github-release.yml',
					with: { tag },
				},
			},
		});
	});

	test('docs/workflows.md: the caller file of the example is github-release.yml with the workflow at v1', () => {
		const section = readFileSync(join(ROOT, 'docs/workflows.md'), 'utf8')
			.split(/^## /m)
			.find((part) => part.startsWith('GitHub Release\n'));
		const example = /^```yaml\n([\s\S]*?)^```$/m.exec(section ?? '')?.[1] ?? '';
		const own = readFileSync(join(ROOT, '.github/workflows/github-release.yml'), 'utf8').replace(
			'./.github/workflows/canon-github-release.yml',
			'alxwlw/stack/.github/workflows/canon-github-release.yml@v1',
		);
		expect(parseYaml(example)).toStrictEqual(parseYaml(own));
	});
});
