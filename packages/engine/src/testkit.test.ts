import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { check } from './check.ts';
import {
	fakeCommandPorts,
	fakeGuardrailRunner,
	fakeRepoRulesReader,
	put,
	repoRoot,
	ROOT,
	runTool,
	testCanon,
	testEnv,
	testRepo,
	toolJson,
	withTmpRoot,
} from './testkit.ts';

test('fakeGuardrailRunner: a function row gets cwd and env, the journal keeps cwd and env, an unknown call throws', () => {
	const seen: unknown[] = [];
	const fake = fakeGuardrailRunner({
		x: (cwd, env) => {
			seen.push(cwd, env);
			return { code: 3, out: 'fn', err: '' };
		},
		y: { code: 0, out: 'val', err: '' },
	});
	expect(fake.run('x', [], '/d', { A: '1' })).toStrictEqual({ code: 3, out: 'fn', err: '' });
	expect(seen).toStrictEqual(['/d', { A: '1' }]);
	expect(fake.run('y', [], undefined, {})).toStrictEqual({ code: 0, out: 'val', err: '' });
	expect(() => fake.run('z', ['q'], undefined, {})).toThrow('unexpected call: z q');
	expect(fake.calls[0]).toStrictEqual({ cmd: 'x', argv: [], cwd: '/d', env: { A: '1' } });
	expect(fake.calls).toHaveLength(3);
});

test('withTmpRoot removes the directory both after a return and after an exception', () => {
	let d = '';
	withTmpRoot((x) => {
		d = x;
		expect(existsSync(x)).toBe(true);
	});
	expect(d).not.toBe('');
	expect(existsSync(d)).toBe(false);
	let e = '';
	expect(() =>
		withTmpRoot((x) => {
			e = x;
			throw new Error('boom');
		}),
	).toThrow('boom');
	expect(e).not.toBe('');
	expect(existsSync(e)).toBe(false);
});

test('testEnv: the GITHUB_* keys of the process environment are dropped, explicit overrides stay', () => {
	const prior = process.env.GITHUB_ACTIONS;
	process.env.GITHUB_ACTIONS = 'true';
	try {
		expect('GITHUB_ACTIONS' in testEnv()).toBe(false);
		expect(testEnv({ GITHUB_X: '1' }).GITHUB_X).toBe('1');
	} finally {
		if (prior === undefined) Reflect.deleteProperty(process.env, 'GITHUB_ACTIONS');
		else process.env.GITHUB_ACTIONS = prior;
	}
});

test('toolJson: stdout that is not JSON is an error with the parse text, the run context and the cause', () => {
	const run = { status: 1, stdout: 'nope', stderr: '', ctx: 'run-context' };
	let thrown: unknown;
	try {
		toolJson(run);
	} catch (e) {
		thrown = e;
	}
	const error = thrown as Error;
	expect(error.message).toMatch(/^stdout is not JSON: JSON Parse error[^\n]*\nrun-context$/);
	expect(error.cause).toBeInstanceOf(SyntaxError);
});

test('runTool: a binary that did not start is an error with its path and the reason', () => {
	const bin = join(tmpdir(), 'stack-no-such-bin');
	expect(() => runTool(bin, [], tmpdir())).toThrow(`${bin}: did not start: `);
});

test('fakeRepoRulesReader: a call beyond the given answers throws', () => {
	const fake = fakeRepoRulesReader({ code: 0, out: 'one', err: '' });
	expect(fake.read(['a'], {}).out).toBe('one');
	expect(() => fake.read(['b'], {})).toThrow('one call too many of the repo-rules port');
});

test('fakeCommandPorts: a Guardrails tool run without a fake port throws', () => {
	const runner = fakeCommandPorts().ports.guardrails('/r');
	expect(() => runner('tool', ['-x'], undefined, {})).toThrow(
		'a Guardrails tool was run without a fake port: tool -x',
	);
});

describe('repoRoot', () => {
	// The testkit directory as pnpm installs it: by itself it says nothing about the repository.
	const installed = '/nowhere/node_modules/.pnpm/e/node_modules/@scope/engine/src';

	// Two workspaces, one inside another: the nearest one up from cwd is not just any of them.
	function workspace(): string {
		const root = mkdtempSync(join(tmpdir(), 'stack-workspace-'));
		for (const at of ['.', 'packages/nested']) put(root, join(at, 'pnpm-workspace.yaml'), '');
		put(root, 'packages/x/src/a.ts', '');
		put(root, 'packages/nested/src/a.ts', '');
		return root;
	}

	test.each(['/a/b/packages/engine/src', '/a/my_node_modules/packages/engine/src'])(
		'without a node_modules directory in the path it goes three levels up and ignores cwd: %s',
		(dir) => {
			expect(repoRoot(dir, workspace())).toBe(join(dir, '..', '..', '..'));
		},
	);

	test.each(['.', 'packages/x', 'packages/x/src'])(
		'from node_modules it takes the nearest directory up from cwd with a pnpm-workspace.yaml: %s',
		(cwd) => {
			const root = workspace();
			expect(repoRoot(installed, join(root, cwd))).toBe(root);
		},
	);

	test('from node_modules a nested workspace is closer than the outer one', () => {
		const root = workspace();
		expect(repoRoot(installed, join(root, 'packages/nested/src'))).toBe(
			join(root, 'packages/nested'),
		);
	});

	test('from node_modules without a pnpm-workspace.yaml above cwd it is an error naming cwd', () => {
		const cwd = mkdtempSync(join(tmpdir(), 'stack-no-workspace-'));
		expect(() => repoRoot(installed, cwd)).toThrow(
			new Error(`testkit: no pnpm-workspace.yaml above ${cwd}`),
		);
	});
});

test('ROOT from the package directory is the same as from the root', () => {
	const probe = join(mkdtempSync(join(tmpdir(), 'stack-root-')), 'probe.test.ts');
	writeFileSync(
		probe,
		`import { test } from 'bun:test';
import { ROOT } from '${join(import.meta.dir, 'testkit.ts')}';

test('probe', () => console.log('ROOT=' + ROOT));
`,
	);
	for (const cwd of [ROOT, join(ROOT, 'packages', 'repo-rules')]) {
		const r = Bun.spawnSync(['bun', 'test', probe], { cwd, env: testEnv() });
		expect(r.exitCode, r.stderr.toString()).toBe(0);
		expect(/^ROOT=(.*)$/m.exec(r.stdout.toString())?.[1], cwd).toBe(ROOT);
	}
}, 20_000);

test('testRepo agrees with the canon on all three kinds of file: check is silent', () => {
	const canon = testCanon({
		files: [
			{ dest: 'verbatim.txt', content: 'v\n' },
			{ dest: 'seed.txt', content: 's\n', strategy: 'create-if-absent' },
			{ dest: 'AGENTS.md', content: 'text\n', strategy: 'block' },
		],
	});
	expect(check(testRepo(canon), canon, [])).toStrictEqual([]);
});
