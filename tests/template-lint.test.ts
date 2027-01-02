// The linter that a canon from `keepcanon create` brings to its consumers: `.oxlintrc.json`, the catalog entry and
// `<command>-lint.yml`, whose step runs here with the oxlint of this repository.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import JSON5 from 'json5';
import { parse as parseYaml } from 'yaml';

import { fakeBin, ROOT, runTool, testEnv } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';
import { CANON_FILES, createdRepository, type Job } from './testkit-template.ts';

describe.each<['public' | 'closed', string | undefined]>([
	['public', undefined],
	['closed', 'npm.pkg.github.com'],
])('the linter of the created repository: %s', (kind, registry) => {
	const { root, text, workflow } = createdRepository(kind, registry);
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
		// Without a workspace file the catalog is left alone for any package.json.
		put(dir, 'pnpm-workspace.yaml', 'minimumReleaseAge: 0\n');
		must(dir, 'init', '--profile', 'node');
		must(dir, 'sync');
		const workspace = join(dir, 'pnpm-workspace.yaml');
		const catalog = () => readFileSync(workspace, 'utf8');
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
		const setup = 'alxwlw/keepcanon/.github/actions/setup@v1';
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
