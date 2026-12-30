// The repository written by `stack-engine create`: its workflows call ours within the contract, checking and release
// pass without the network. The engine is linked in, so `pnpm install` is not needed.
import { spawnSync } from 'node:child_process';
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';

import { beforeAll, describe, expect, test } from 'bun:test';
import JSON5 from 'json5';
import { parse as parseYaml } from 'yaml';

import { AUTHOR_COMMANDS, runAuthor } from '../packages/engine/src/author.ts';
import { parsePins } from '../packages/engine/src/canon.ts';
import { COMMANDS } from '../packages/engine/src/command.ts';
import { createCanon } from '../packages/engine/src/create.ts';
import { parseNpmrc } from '../packages/engine/src/npmrc.ts';
import { npmRegistry, publishTargets, releasePackages } from '../packages/engine/src/release.ts';
import { githubApi } from '../packages/engine/src/rollout.ts';
import { fakeBin, protoBin, ROOT, runTool, testEnv } from '../packages/engine/src/testkit.ts';
import { runStep, type WorkflowStep } from '../packages/engine/src/testkit-step.ts';
import { checkWorkflowHygiene } from '../packages/engine/src/workflow-hygiene.ts';
import {
	callProblems,
	callsOf,
	contractOf,
	excess,
	permissionRequests,
	type Perms,
	WORKFLOWS,
} from './testkit-calls.ts';

const ENGINE_DIR = join(ROOT, 'packages', 'engine');
const ENGINE = JSON.parse(readFileSync(join(ENGINE_DIR, 'package.json'), 'utf8')) as {
	name: string;
	version: string;
};
const CANON_FILES = 'packages/canon/canon/files/';
const PUBLISH = {
	public: '.github/workflows/canon-publish.yml',
	closed: '.github/workflows/canon-publish-registry.yml',
};

/** A command of the author in the canon repository, in this same process. */
async function author(cwd: string, ...argv: string[]) {
	const lines: string[] = [];
	const code = await runAuthor(
		{ argv, env: {}, cwd, engine: ENGINE },
		{ print: (_, line) => void lines.push(line), publisher: npmRegistry, github: githubApi },
	);
	return { code, lines };
}

/** The content of all files of the directory, except node_modules and .git. */
function snapshot(dir: string): Record<string, string> {
	return Object.fromEntries(
		readdirSync(dir, { recursive: true, withFileTypes: true })
			.filter((e) => e.isFile())
			.map((e) => join(e.parentPath, e.name))
			.map((path) => [relative(dir, path), path] as const)
			.filter(([path]) => !/^(?:node_modules|\.git)\//.test(path))
			.toSorted(([a], [b]) => (a < b ? -1 : 1))
			.map(([path, full]) => [path, readFileSync(full, 'utf8')]),
	);
}

type Job = {
	needs?: string;
	if?: string;
	uses?: string;
	permissions?: Perms;
	with?: Record<string, unknown>;
	secrets?: Record<string, unknown>;
	steps?: (WorkflowStep & { uses?: string; name?: string })[];
};
type Workflow = {
	name?: string;
	on?: unknown;
	permissions?: Perms;
	concurrency?: unknown;
	jobs: Record<string, Job>;
};

describe.each<['public' | 'closed', string | undefined]>([
	['public', undefined],
	['closed', 'npm.pkg.github.com'],
])('the created repository: %s', (kind, registry) => {
	const root = mkdtempSync(join(tmpdir(), `stack-template-${kind}-`));
	createCanon({
		dir: root,
		package: '@acme/canon',
		command: 'acme',
		repo: 'acme/canon',
		...(registry === undefined ? {} : { registry }),
		engine: ENGINE,
	});
	const link = join(root, 'node_modules', ENGINE.name);
	mkdirSync(dirname(link), { recursive: true });
	symlinkSync(ENGINE_DIR, link);

	const files = snapshot(root);
	const text = (path: string): string => {
		const found = files[path];
		if (found === undefined) throw new Error(`no file ${path}`);
		return found;
	};
	const workflow = (path: string): Workflow => parseYaml(text(path)) as Workflow;
	// The own workflows of the canon and those it puts into a consumer.
	const workflows = Object.keys(files).filter((path) => path.endsWith('.yml'));

	// A consumer repository left by a ci.yml step, and the canon entry in it.
	let consumer = '';
	const entry = (...argv: string[]) =>
		runTool('bun', [join(root, 'packages/canon/src/cli.mjs'), ...argv], consumer);

	describe('ci.yml', () => {
		const steps = workflow('.github/workflows/ci.yml').jobs['ci']?.steps ?? [];
		// pnpm exec takes the command from node_modules/.bin, which does not exist without an install.
		const env = (over: Record<string, string>) =>
			testEnv({
				...fakeBin({ pnpm: `shift 2; exec bun '${ENGINE_DIR}/src/author-bin.mjs' "$@"` }).env,
				...over,
			});

		beforeAll(() => {
			const tmp = mkdtempSync(join(tmpdir(), 'stack-template-consumer-'));
			const step = runStep(
				steps.find((s) => s.run?.includes('cli.mjs init')),
				{ env: env({ TMPDIR: tmp }), cwd: root },
			);
			expect(step.status, step.stdout + step.stderr).toBe(0);
			const [made = ''] = readdirSync(tmp);
			consumer = join(tmp, made);
		});

		test('schema.json is fresh: the step is green, after a settings edit it is red', () => {
			const step = steps.find((s) => s.run?.includes('schema'));
			expect(step?.run).toBe('pnpm exec stack-engine schema --check');
			expect(runStep(step, { env: env({}), cwd: root }).status).toBe(0);

			const stale = mkdtempSync(join(tmpdir(), 'stack-template-stale-'));
			cpSync(root, stale, { recursive: true });
			appendFileSync(join(stale, 'packages/canon/schema.json'), ' ');
			const r = runStep(step, { env: env({}), cwd: stale });
			expect([r.status, r.stderr]).toStrictEqual([
				1,
				'packages/canon/schema.json is stale: run stack-engine schema\n',
			]);
		});

		test('an empty repository adopted the canon: the files are in place, check is green', () => {
			expect(Object.keys(snapshot(consumer))).toStrictEqual([
				'.acme.jsonc',
				'.editorconfig',
				'.github/workflows/acme-check.yml',
				'.github/workflows/acme-lint.yml',
				'.github/workflows/acme-sync.yml',
				'.oxlintrc.json',
				'.prototools',
				'AGENTS.md',
				'package.json',
			]);
		});

		test('a repeated sync changes nothing, an edit of a canon file turns check red', () => {
			const before = snapshot(consumer);
			const again = entry('sync');
			expect(again.status, again.ctx).toBe(0);
			expect(snapshot(consumer)).toStrictEqual(before);

			appendFileSync(join(consumer, '.editorconfig'), '# not from the canon\n');
			const drift = entry('check');
			expect(drift.status, drift.ctx).toBe(1);
			expect(drift.stderr).toContain('.editorconfig');
			expect(entry('sync').status).toBe(0);
			expect(snapshot(consumer)).toStrictEqual(before);
		});
	});

	describe('agent instructions', () => {
		const cli = (cwd: string, ...argv: string[]) =>
			runTool('bun', [join(root, 'packages/canon/src/cli.mjs'), ...argv], cwd);
		// A consumer that adopted the canon: its own files are in it before the first sync.
		const connect = (own: Record<string, string> = {}): string => {
			const dir = mkdtempSync(join(tmpdir(), 'stack-template-agents-'));
			const all = { 'package.json': '{ "name": "consumer", "private": true }\n', ...own };
			for (const [path, content] of Object.entries(all)) writeFileSync(join(dir, path), content);
			for (const argv of [['init', '--profile', 'node'], ['sync']]) {
				const r = cli(dir, ...argv);
				expect(r.status, r.ctx).toBe(0);
			}
			return dir;
		};
		const read = (dir: string, path: string): string => readFileSync(join(dir, path), 'utf8');
		const source = (): string => text(`${CANON_FILES}agents.md`);
		const BEGIN = '<!-- BEGIN:acme - written by `acme sync`, edits here are overwritten -->';
		const block = (): string => `${BEGIN}\n\n${source().trim()}\n\n<!-- END:acme -->\n`;

		test('without agent files: sync creates AGENTS.md with one block, check is green', () => {
			const dir = connect();
			expect(read(dir, 'AGENTS.md')).toBe(block());
			expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
			const r = cli(dir, 'check');
			expect(r.status, r.ctx).toBe(0);
		});

		test('an edit inside the block turns check red and names the file, after the block it stays green', () => {
			const dir = connect();
			appendFileSync(join(dir, 'AGENTS.md'), '\nA rule of the repository itself.\n');
			const outside = cli(dir, 'check');
			expect(outside.status, outside.ctx).toBe(0);

			const edited = read(dir, 'AGENTS.md').replace('## Shared toolchain', '## Our toolchain');
			writeFileSync(join(dir, 'AGENTS.md'), edited);
			const inside = cli(dir, 'check');
			expect(inside.status, inside.ctx).toBe(1);
			expect(inside.stderr).toContain('canon block in AGENTS.md differs from canon');
		});

		test('there is only CLAUDE.md: the block is appended to it, AGENTS.md is not created', () => {
			const dir = connect({ 'CLAUDE.md': '# Own é\n' });
			expect(read(dir, 'CLAUDE.md')).toBe(`# Own é\n\n${block()}`);
			expect(existsSync(join(dir, 'AGENTS.md'))).toBe(false);
			const r = cli(dir, 'check');
			expect(r.status, r.ctx).toBe(0);
		});

		test('the block text: command and package are filled in, every named path exists in the consumer', () => {
			const words = source();
			const quoted = [...words.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '');
			expect(quoted).toContain('@acme/canon');
			expect(quoted).toContain('acme sync');
			expect(quoted).toContain('pnpm exec acme check');
			expect(quoted).toContain('typescript/no-explicit-any');
			const sentences = words.replaceAll(/\s+/g, ' ');
			expect(sentences).toContain('Do not write `any`: take `unknown` and narrow it.');
			// A repository that holds the linter files by exceptions gets the same block.
			expect(sentences).toContain(
				'unless an exception holds `.oxlintrc.json`, `pnpm exec oxlint --disable-nested-config`;',
			);
			// Paths are in backticks and as the link address of the settings file; workflows are named by names inside their directory.
			const linked = [...words.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1] ?? '');
			const paths = [...new Set([...quoted, ...linked])].filter(
				// A rule name of the linter has a slash and is not a path.
				(q) =>
					!['@acme/canon', 'typescript/no-explicit-any'].includes(q) &&
					!q.includes(' ') &&
					/^\.|\/|\.yml$/.test(q),
			);
			expect(paths.toSorted()).toStrictEqual([
				'.acme.jsonc',
				'.editorconfig',
				'.github/workflows',
				'.oxlintrc.json',
				'.prototools',
				'acme-check.yml',
				'acme-lint.yml',
				'acme-sync.yml',
			]);
			const dir = connect();
			const there = (path: string) =>
				existsSync(join(dir, path.endsWith('.yml') ? `.github/workflows/${path}` : path));
			expect(paths.filter((path) => !there(path))).toStrictEqual([]);
			expect(words).toContain('https://github.com/acme/canon');
			// The consumer agent would read a "fill in here" placeholder.
			expect(words).not.toMatch(/__[A-Z]+__|TODO|your style here|fill in/i);
		});
	});

	describe('linter', () => {
		const LINT = '.github/workflows/acme-lint.yml';
		const lintSteps = () => workflow(`${CANON_FILES}acme-lint.yml`).jobs['lint']?.steps ?? [];
		const lintStep = () => lintSteps().find((s) => s.run !== undefined);
		const OFF = '{ "rules": { "typescript/no-explicit-any": "off" } }\n';
		const ANY = 'export const parse = (x: any) => x;\n';
		const cli = (cwd: string, ...argv: string[]) =>
			runTool('bun', [join(root, 'packages/canon/src/cli.mjs'), ...argv], cwd);
		const must = (cwd: string, ...argv: string[]) => {
			const r = cli(cwd, ...argv);
			expect(r.status, r.ctx).toBe(0);
		};
		const put = (dir: string, path: string, content: string) => {
			mkdirSync(dirname(join(dir, path)), { recursive: true });
			writeFileSync(join(dir, path), content);
		};
		// Outside the tree of this repository: oxlint would find a config of its own above.
		const repo = (): string => {
			const dir = mkdtempSync(join(tmpdir(), 'stack-template-oxlint-'));
			put(dir, 'package.json', '{ "name": "consumer", "private": true }\n');
			return dir;
		};
		// The step of the workflow as it is written, with the oxlint of this repository behind `pnpm exec`.
		const lint = (cwd: string) => {
			const bin = `[ "$1 $2" = "exec oxlint" ] || exit 97; shift 2; exec '${ROOT}/node_modules/.bin/oxlint' "$@"`;
			const r = runStep(lintStep(), { env: testEnv(fakeBin({ pnpm: bin }).env), cwd });
			return { status: r.status, output: r.stdout + r.stderr };
		};

		test.each<[string, Record<string, string>, number]>([
			['no code at all', {}, 0],
			['an any', { 'src/bad.ts': ANY }, 1],
			[
				'an any and a nested config that turns the rule off',
				{ 'src/bad.ts': ANY, 'src/.oxlintrc.json': OFF },
				1,
			],
			['unknown in place of any', { 'src/good.ts': ANY.replace('any', 'unknown') }, 0],
			[
				'a finding of the correctness category',
				{ 'src/bad.js': 'export const f = () => { debugger; };\n' },
				1,
			],
		])('the step in a consumer, %s', (_name, own, status) => {
			const dir = repo();
			must(dir, 'init', '--profile', 'node');
			must(dir, 'sync');
			for (const [path, content] of Object.entries(own)) put(dir, path, content);
			const r = lint(dir);
			expect(r.status, r.output).toBe(status);
			if (status === 1)
				expect(r.output).toContain('src/bad.ts' in own ? 'no-explicit-any' : 'no-debugger');
		});

		// Why a consumer of a canon that gains the linter installs it itself (docs/canon-author.md).
		test('the catalog gets oxlint only once package.json refers to it, at the version of the canon', () => {
			const dir = repo();
			must(dir, 'init', '--profile', 'node');
			must(dir, 'sync');
			const workspace = join(dir, 'pnpm-workspace.yaml');
			const catalog = () => (existsSync(workspace) ? readFileSync(workspace, 'utf8') : '');
			expect(readFileSync(join(dir, 'package.json'), 'utf8')).not.toContain('oxlint');
			expect(catalog()).not.toContain('oxlint');
			must(dir, 'check');

			// What `pnpm add -D --save-catalog-name=dev oxlint` writes, with a newer release than the canon's.
			const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as object;
			put(
				dir,
				'package.json',
				JSON.stringify({ ...manifest, devDependencies: { oxlint: 'catalog:dev' } }),
			);
			put(dir, 'pnpm-workspace.yaml', 'catalogs:\n  dev:\n    oxlint: 9.9.9\n');
			must(dir, 'sync');
			const canon = JSON.parse(text('packages/canon/canon/catalogs.json')) as {
				dev: Record<string, string>;
			};
			expect((parseYaml(catalog()) as { catalogs: typeof canon }).catalogs.dev['oxlint']).toBe(
				canon.dev['oxlint'] ?? '',
			);
			must(dir, 'check');
		});

		test('exceptions added after the sync: stale while the files stay, green once they are deleted', () => {
			const dir = repo();
			must(dir, 'init', '--profile', 'node');
			must(dir, 'sync');
			const config = JSON5.parse(readFileSync(join(dir, '.acme.jsonc'), 'utf8')) as object;
			const reason = 'violations are not fixed yet';
			const exceptions = ['.oxlintrc.json', LINT].map((file) => ({ file, reason }));
			put(dir, '.acme.jsonc', JSON.stringify({ ...config, exceptions }));
			const stale = cli(dir, 'check');
			expect(stale.status, stale.ctx).toBe(1);
			expect(stale.stderr).toContain('stale-exception');
			rmSync(join(dir, '.oxlintrc.json'));
			rmSync(join(dir, LINT));
			must(dir, 'check');
		});

		test('a rule turned off in the config of the consumer: check is red and names the file, sync restores it', () => {
			const dir = repo();
			must(dir, 'init', '--profile', 'node');
			must(dir, 'sync');
			const canon = readFileSync(join(dir, '.oxlintrc.json'), 'utf8');
			put(dir, '.oxlintrc.json', OFF);
			const drift = cli(dir, 'check');
			expect(drift.status, drift.ctx).toBe(1);
			expect(drift.stderr).toContain('.oxlintrc.json');
			must(dir, 'sync');
			expect(readFileSync(join(dir, '.oxlintrc.json'), 'utf8')).toBe(canon);
		});

		test('a repository with its own linter holds both files by exceptions: sync leaves them, check is green', () => {
			const dir = repo();
			put(dir, '.oxlintrc.json', OFF);
			must(dir, 'init', '--profile', 'node');
			const config = JSON5.parse(readFileSync(join(dir, '.acme.jsonc'), 'utf8')) as object;
			const reason = 'violations are not fixed yet';
			const exceptions = ['.oxlintrc.json', LINT].map((file) => ({ file, reason }));
			put(dir, '.acme.jsonc', JSON.stringify({ ...config, exceptions }));
			must(dir, 'sync');
			expect(readFileSync(join(dir, '.oxlintrc.json'), 'utf8')).toBe(OFF);
			expect(existsSync(join(dir, LINT))).toBe(false);
			must(dir, 'check');
		});

		test('the command of the agent instructions starts the command of the step', () => {
			const command = /`(pnpm exec oxlint[^`]*)`/.exec(text(`${CANON_FILES}agents.md`))?.[1];
			expect(command).toBe('pnpm exec oxlint --disable-nested-config');
			expect(lintStep()?.run?.trim()).toStartWith(`${command} `);
		});

		test('lint in a consumer: the triggers and group of check; a closed one has the registry and read token', () => {
			const { on, concurrency, jobs } = workflow(`${CANON_FILES}acme-lint.yml`);
			const check = workflow(`${CANON_FILES}acme-check.yml`);
			expect({ on, concurrency }).toStrictEqual({ on: check.on, concurrency: check.concurrency });
			const setup = 'alxwlw/stack/.github/actions/setup@v1';
			expect(jobs).toStrictEqual({
				lint: {
					'runs-on': "${{ vars.RUNNER_LABEL || 'ubuntu-latest' }}",
					'timeout-minutes': 15,
					...(registry === undefined
						? {}
						: { env: { STACK_REGISTRY_TOKEN: '${{ secrets.ACME_REGISTRY_TOKEN }}' } }),
					steps: [
						{ uses: 'actions/checkout@v7' },
						registry === undefined
							? { uses: setup }
							: { uses: setup, with: { registry, 'registry-scope': '@acme' } },
						{ run: 'pnpm exec oxlint --disable-nested-config --no-error-on-unmatched-pattern' },
					],
				},
			} as unknown as Record<string, Job>);
		});
	});

	test('actionlint accepts the workflows of the repository and of the consumer', () => {
		const dir = mkdtempSync(join(tmpdir(), 'stack-template-lint-'));
		mkdirSync(join(dir, WORKFLOWS), { recursive: true });
		// actionlint checks a local `uses: ./…` only inside a git repository.
		spawnSync('git', ['init', '-q', dir]);
		for (const path of workflows) cpSync(join(root, path), join(dir, WORKFLOWS, basename(path)));
		const r = runTool(protoBin('actionlint'), ['-no-color'], dir);
		expect({ status: r.status, stdout: r.stdout }, r.ctx).toStrictEqual({ status: 0, stdout: '' });
		expect(workflows).toHaveLength(6);
	}, 30_000);

	test('product calls: the list is exact, inputs and secrets within the contract, caller permissions not narrower', () => {
		const calls = workflows.flatMap((path) => callsOf(path, text(path)));
		// Without a ref it is the repository's own ci.yml, called from publish.yml.
		const ours = calls.filter((c) => c.ref !== null);
		expect(ours.map((c) => [c.from, c.target])).toStrictEqual([
			['.github/workflows/ci.yml', '.github/actions/setup/action.yml'],
			['.github/workflows/publish.yml', PUBLISH[kind]],
			['.github/workflows/rollout.yml', '.github/workflows/canon-rollout.yml'],
			[`${CANON_FILES}acme-check.yml`, '.github/workflows/check.yml'],
			[`${CANON_FILES}acme-lint.yml`, '.github/actions/setup/action.yml'],
			[`${CANON_FILES}acme-sync.yml`, '.github/workflows/sync.yml'],
		]);
		expect(calls.filter((c) => c.ref === null).map((c) => [c.from, c.job])).toStrictEqual([
			['.github/workflows/publish.yml', 'checks'],
		]);
		for (const call of ours) {
			expect({
				from: call.from,
				ref: call.ref,
				problems: callProblems(call, contractOf(call.target)),
			}).toStrictEqual({ from: call.from, ref: 'v1', problems: [] });
			if (call.step !== null) continue;
			const wf = workflow(call.from);
			const ceiling = wf.jobs[call.job]?.permissions ?? wf.permissions;
			const requests = permissionRequests(basename(call.target));
			expect(requests.length).toBeGreaterThan(0);
			expect({
				from: call.from,
				excess: requests.flatMap((request) => excess(ceiling, request)),
			}).toStrictEqual({ from: call.from, excess: [] });
		}
	});

	test('the publish permission is only on the publish job, the rest read', () => {
		const rights = Object.fromEntries(
			workflows.map((path) => {
				const { permissions, jobs } = workflow(path);
				const own = Object.entries(jobs).map(([name, job]) => [name, job.permissions]);
				return [path, { top: permissions, jobs: Object.fromEntries(own) as unknown }];
			}),
		);
		const top = { contents: 'read' };
		const publish =
			kind === 'public'
				? { contents: 'read', 'id-token': 'write' }
				: { contents: 'read', packages: 'write' };
		expect(rights).toStrictEqual({
			'.github/workflows/ci.yml': { top, jobs: { ci: undefined } },
			'.github/workflows/publish.yml': { top, jobs: { checks: undefined, publish } },
			'.github/workflows/rollout.yml': { top, jobs: { dispatch: undefined } },
			[`${CANON_FILES}acme-check.yml`]: { top, jobs: { check: undefined } },
			[`${CANON_FILES}acme-lint.yml`]: { top, jobs: { lint: undefined } },
			[`${CANON_FILES}acme-sync.yml`]: { top, jobs: { sync: undefined } },
		});
	});

	// The call contract checks the names of inputs and secrets; when a workflow runs and what it passes in them is here, in full.
	describe('workflow wiring', () => {
		const wiring = (path: string) => {
			const { on, concurrency, jobs } = workflow(path);
			return { on, concurrency, jobs };
		};
		const PRODUCT = 'alxwlw/stack/.github/workflows';
		const closed = registry === undefined ? {} : { registry, 'registry-scope': '@acme' };
		const readToken =
			registry === undefined ? {} : { 'registry-token': '${{ secrets.ACME_REGISTRY_TOKEN }}' };
		const bot = {
			'app-id': '${{ secrets.ACME_BOT_APP_ID }}',
			'app-private-key': '${{ secrets.ACME_BOT_PRIVATE_KEY }}',
		};
		// A PR cancels its previous run, a push does not.
		const perRun = {
			group:
				"${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}",
			'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
		};

		test('ci.yml: a PR, a push to main and a call from publish.yml; the step checks the canon on an empty repository', () => {
			const { on, concurrency, jobs } = wiring('.github/workflows/ci.yml');
			expect(on).toStrictEqual({
				pull_request: null,
				push: { branches: ['main'] },
				workflow_call: null,
			});
			expect(concurrency).toStrictEqual(perRun);
			expect(jobs['ci']?.steps?.map((s) => s.run)).toStrictEqual([
				undefined,
				undefined,
				'pnpm exec stack-engine schema --check',
				[
					'repo="$(mktemp -d)"',
					`echo '{ "name": "consumer", "private": true }' > "$repo/package.json"`,
					'bun packages/canon/src/cli.mjs init --profile node --repo "$repo"',
					'bun packages/canon/src/cli.mjs sync --repo "$repo"',
					'bun packages/canon/src/cli.mjs check --repo "$repo"',
					'',
				].join('\n'),
			]);
		});

		test('publish.yml: on a version tag, after the checks', () => {
			expect(wiring('.github/workflows/publish.yml')).toStrictEqual({
				on: { push: { tags: ['v[0-9]*.[0-9]*.[0-9]*'] } },
				concurrency: {
					group: '${{ github.workflow }}-${{ github.ref }}',
					'cancel-in-progress': false,
				},
				jobs: {
					checks: { uses: './.github/workflows/ci.yml' },
					publish:
						registry === undefined
							? {
									needs: 'checks',
									permissions: { contents: 'read', 'id-token': 'write' },
									uses: `${PRODUCT}/canon-publish.yml@v1`,
								}
							: {
									needs: 'checks',
									permissions: { contents: 'read', packages: 'write' },
									uses: `${PRODUCT}/canon-publish-registry.yml@v1`,
									with: closed,
									secrets: { 'registry-token': '${{ secrets.ACME_PUBLISH_TOKEN }}' },
								},
				},
			});
		});

		test('rollout.yml: after publish on a tag and by hand, the version from the input or the tag name', () => {
			const version = '${{ inputs.version || github.event.workflow_run.head_branch }}';
			expect(wiring('.github/workflows/rollout.yml')).toStrictEqual({
				on: {
					workflow_run: { workflows: ['publish'], types: ['completed'] },
					workflow_dispatch: {
						inputs: {
							version: {
								description: 'released version to send again, the name of its tag (v1.2.3)',
								type: 'string',
								required: true,
							},
						},
					},
				},
				concurrency: {
					group: `\${{ github.workflow }}-${version}`,
					'cancel-in-progress': false,
				},
				jobs: {
					dispatch: {
						if: "github.event_name == 'workflow_dispatch' || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push')",
						uses: `${PRODUCT}/canon-rollout.yml@v1`,
						with: {
							version,
							'wave-size': '${{ vars.ROLLOUT_WAVE_SIZE }}',
							'wave-pause-minutes': '${{ vars.ROLLOUT_WAVE_PAUSE_MINUTES }}',
						},
						secrets: bot,
					},
				},
			});
			// workflow_run recognizes publish.yml by name.
			expect(workflow('.github/workflows/publish.yml').name).toBe('publish');
		});

		test('check in a consumer: the package, command and settings file of the canon; a closed one has the registry and read token', () => {
			expect(wiring(`${CANON_FILES}acme-check.yml`)).toStrictEqual({
				on: { pull_request: null, push: { branches: ['main'] } },
				concurrency: perRun,
				jobs: {
					check: {
						uses: `${PRODUCT}/check.yml@v1`,
						with: { package: '@acme/canon', command: 'acme', config: '.acme.jsonc', ...closed },
						...(registry === undefined ? {} : { secrets: readToken }),
					},
				},
			});
		});

		test('sync in a consumer: the version from the run, the bot keys; a closed one has the registry and read token', () => {
			expect(wiring(`${CANON_FILES}acme-sync.yml`)).toStrictEqual({
				on: {
					workflow_dispatch: {
						inputs: {
							version: {
								description: 'released version of the canon, 1.2.3',
								type: 'string',
								required: true,
							},
						},
					},
				},
				concurrency: {
					group: '${{ github.workflow }}-${{ github.run_id }}',
					'cancel-in-progress': false,
				},
				jobs: {
					sync: {
						uses: `${PRODUCT}/sync.yml@v1`,
						with: { version: '${{ inputs.version }}', package: '@acme/canon', ...closed },
						secrets: { ...bot, ...readToken },
					},
				},
			});
		});
	});

	test('workflow hygiene: permissions, concurrency and timeout-minutes are in place', () => {
		const own = new Map(workflows.map((path) => [`${WORKFLOWS}${basename(path)}`, text(path)]));
		expect(checkWorkflowHygiene(own)).toStrictEqual([]);
	});

	test('the package goes where publishing and the consumer look for it', () => {
		const [pkg, ...others] = releasePackages(root);
		expect(others).toStrictEqual([]);
		// The scope line is the one setup writes into the job npmrc from the registry and registry-scope inputs.
		const calls = [
			workflow('.github/workflows/publish.yml').jobs['publish'],
			workflow(`${CANON_FILES}acme-check.yml`).jobs['check'],
			workflow(`${CANON_FILES}acme-sync.yml`).jobs['sync'],
		].map((job) => [job?.with?.['registry'], job?.with?.['registry-scope']]);
		if (registry === undefined) {
			expect(calls).toStrictEqual(Array.from({ length: 3 }, () => [undefined, undefined]));
			expect(pkg?.registry).toBeUndefined();
			return;
		}
		expect(calls).toStrictEqual(Array.from({ length: 3 }, () => [registry, '@acme']));
		const npmrc = parseNpmrc(`@acme:registry=https://${registry}/\n`, {});
		expect(publishTargets(releasePackages(root), npmrc)('@acme/canon')).toStrictEqual({
			url: `https://${registry}`,
		});
	});

	test('check-tag of the first tag is green; version changes the manifest and catalog and restores them byte for byte', async () => {
		expect(await author(root, 'check-tag', 'v0.1.0')).toStrictEqual({ code: 0, lines: [] });
		expect((await author(root, 'version', '0.2.0')).code).toBe(0);
		const changed = snapshot(root);
		expect(Object.keys(files).filter((path) => changed[path] !== files[path])).toStrictEqual([
			'packages/canon/canon/catalogs.json',
			'packages/canon/package.json',
		]);
		expect(JSON.parse(changed['packages/canon/package.json'] ?? '')).toMatchObject({
			version: '0.2.0',
		});
		expect(JSON.parse(changed['packages/canon/canon/catalogs.json'] ?? '')).toStrictEqual({
			dev: { '@acme/canon': '0.2.0', oxlint: expect.any(String) as unknown },
		});
		// The README sets a stub version and restores 0.1.0 before the first tag.
		expect((await author(root, 'version', '0.1.0')).code).toBe(0);
		expect(snapshot(root)).toStrictEqual(files);
	});

	describe('README.md', () => {
		const readme = text('README.md');

		test('the commands exist', () => {
			const used = (program: string) =>
				[...readme.matchAll(new RegExp(`(?:exec |\`)${program} ([a-z][\\w-]*)`, 'g'))].map(
					(m) => m[1] ?? '',
				);
			const authors = used('stack-engine');
			expect(authors).toContain('version');
			expect(authors.filter((name) => !Object.hasOwn(AUTHOR_COMMANDS, name))).toStrictEqual([]);
			const consumers = used('acme');
			expect(new Set(consumers)).toStrictEqual(new Set(['sync', 'check', 'init']));
			expect(consumers.filter((name) => !Object.hasOwn(COMMANDS, name))).toStrictEqual([]);
		});

		// Without a catalog `pnpm add` writes a range, and the very first check is red (inline-version).
		test('connecting: the package goes into the dev catalog, both conditions are named before the command', () => {
			const add = '\npnpm add -D --save-catalog-name=dev @acme/canon\n';
			expect(readme).toContain(add);
			const before = readme.slice(readme.indexOf('Connect a repository'), readme.indexOf(add));
			expect(before).toContain('pnpm 10.12.1 or later');
			// pnpm does not install a fresh release: because of the repository's own rule or the move from pnpm 10 to the canon pin.
			const words = before.replaceAll('\n', ' ');
			expect(words).toContain('sets `minimumReleaseAge`, or it is still on pnpm 10,');
			expect(words).toContain("add `'@acme/canon'` to `minimumReleaseAgeExclude`");
		});

		test.each([
			['without a trailing newline', 'engine-strict=true'],
			['with a newline', 'engine-strict=true\n'],
			['empty', ''],
		])('connecting: the scope goes into .npmrc on its own line, file %s', (_name, before) => {
			const commands = readme.split('\n').filter((line) => line.endsWith('>> .npmrc'));
			expect(commands).toHaveLength(registry === undefined ? 0 : 1);
			if (registry === undefined) return;
			const dir = mkdtempSync(join(tmpdir(), 'stack-template-npmrc-'));
			writeFileSync(join(dir, '.npmrc'), before);
			expect(runStep({ run: commands[0] ?? '' }, { env: testEnv(), cwd: dir }).status).toBe(0);
			const npmrc = readFileSync(join(dir, '.npmrc'), 'utf8');
			expect(npmrc.split('\n').filter((line) => line !== '')).toStrictEqual([
				...before.split('\n').filter((line) => line !== ''),
				`@acme:registry=https://${registry}`,
			]);
			expect(parseNpmrc(npmrc, {}).scopeRegistry('@acme/canon')).toBe(`https://${registry}`);
		});

		test('every secret the workflows read is named', () => {
			const secrets = new Set(
				workflows.flatMap((path) => [...text(path).matchAll(/secrets\.(\w+)/g)].map((m) => m[1])),
			);
			expect(secrets.size).toBe(kind === 'public' ? 2 : 4);
			for (const name of secrets) expect(readme).toContain(`gh secret set ${name} --repo acme/`);
		});

		test('the bot creation links carry the permissions and a disabled webhook', () => {
			const links = [...readme.matchAll(/\((https:\/\/github\.com\/[^)]*\/apps\/new[^)]*)\)/g)].map(
				(m) => new URL(m[1] ?? ''),
			);
			expect(links.map((url) => url.pathname)).toStrictEqual([
				'/organizations/acme/settings/apps/new',
				'/settings/apps/new',
			]);
			for (const url of links) {
				expect(Object.fromEntries(url.searchParams)).toStrictEqual({
					name: 'acme-canon-bot',
					url: 'https://github.com/acme/canon',
					public: 'false',
					webhook_active: 'false',
					actions: 'write',
					contents: 'write',
					pull_requests: 'write',
					workflows: 'write',
				});
			}
		});
	});

	test('the template pins are those of this repository', () => {
		const rootPins = parsePins(readFileSync(join(ROOT, '.prototools'), 'utf8'));
		const { proto, node, pnpm, bun } = rootPins;
		const shared = { proto, node, pnpm, bun } as typeof rootPins;
		// `npm trust --allow-publish` of the README appeared in 11.15.0; only the canon repository needs it.
		const { npm, ...own } = parsePins(text('.prototools'));
		expect(Bun.semver.satisfies(npm ?? '0.0.0', '>=11.15.0'), `npm ${npm}`).toBe(true);
		expect(own).toStrictEqual(shared);
		expect(parsePins(text(`${CANON_FILES}prototools`))).toStrictEqual(shared);
		const catalogs = JSON.parse(text('packages/canon/canon/catalogs.json')) as {
			dev: Record<string, string>;
		};
		const workspace = parseYaml(readFileSync(join(ROOT, 'pnpm-workspace.yaml'), 'utf8')) as {
			catalogs: { dev: Record<string, string> };
		};
		expect(catalogs.dev['oxlint']).toBe(workspace.catalogs.dev['oxlint'] ?? '');
		const manager = (json: string) =>
			(JSON.parse(json) as { packageManager: string }).packageManager;
		expect(manager(text('package.json'))).toBe(
			manager(readFileSync(join(ROOT, 'package.json'), 'utf8')),
		);
	});

	test('third-party actions have the same versions as in ci.yml of this repository', () => {
		const foreign = (source: string) =>
			new Set(
				[...source.matchAll(/uses: (\S+)/g)]
					.map((m) => m[1] ?? '')
					.filter((uses) => !/^(?:alxwlw\/stack\/|\.\/)/.test(uses)),
			);
		const here = foreign(readFileSync(join(ROOT, WORKFLOWS, 'ci.yml'), 'utf8'));
		const used = [...new Set(workflows.flatMap((path) => [...foreign(text(path))]))];
		expect(used.length).toBeGreaterThan(0);
		expect(used.filter((uses) => !here.has(uses))).toStrictEqual([]);
	});
});

test('the guide "A canon created earlier": the snippet is YAML with the same if as in the template rollout.yml', () => {
	type Rollout = { jobs: { dispatch: { if: string } } };
	const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
	const section =
		read('docs/canon-author.md').split('\n### A canon created earlier\n')[1]?.split('\n## ')[0] ??
		'';
	const blocks = [...section.matchAll(/^```yaml\n([\s\S]*?)^```$/gm)].map((m) => m[1] ?? '');
	expect(blocks).toHaveLength(1);
	const template = parseYaml(
		read('packages/engine/template/common/_github/workflows/rollout.yml'),
	) as Rollout;
	expect((parseYaml(blocks[0] ?? '') as Rollout).jobs?.dispatch?.if).toBe(
		template.jobs.dispatch.if,
	);
});

test('the guide "Instructions for agents": the manifest entry is the one in the template', () => {
	const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
	const section =
		read('docs/canon-author.md').split('\n## Instructions for agents\n')[1]?.split('\n## ')[0] ??
		'';
	const blocks = [...section.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((m) => m[1] ?? '');
	const manifest = JSON.parse(
		read('packages/engine/template/common/packages/canon/canon/manifest.json'),
	) as { files: { strategy?: string }[] };
	expect(JSON.parse(blocks[0] ?? 'null')).toStrictEqual(
		manifest.files.find((entry) => entry.strategy === 'block') ?? {},
	);
});
