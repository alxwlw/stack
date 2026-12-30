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
	testEnv,
	toolJson,
	withTmpRoot,
	testCanon,
	testRepo,
} from './testkit.ts';

test('fakeGuardrailRunner: строка-функция получает cwd и env, журнал держит cwd и env, чужой вызов бросает', () => {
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

test('withTmpRoot удаляет каталог и после возврата, и после исключения', () => {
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

test('testEnv: ключи GITHUB_* окружения процесса отброшены, явные над-значения остаются', () => {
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

test('toolJson: stdout не JSON — ошибка с текстом разбора, контекстом запуска и причиной', () => {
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

test('runTool: бинарь, который не запустился, — ошибка с его путём и причиной', () => {
	const bin = join(tmpdir(), 'stack-no-such-bin');
	expect(() => runTool(bin, [], tmpdir())).toThrow(`${bin}: did not start: `);
});

test('fakeRepoRulesReader: вызов сверх заданных ответов бросает', () => {
	const fake = fakeRepoRulesReader({ code: 0, out: 'one', err: '' });
	expect(fake.read(['a'], {}).out).toBe('one');
	expect(() => fake.read(['b'], {})).toThrow('one call too many of the repo-rules port');
});

test('fakeCommandPorts: запуск инструмента Guardrails без подставного порта бросает', () => {
	const runner = fakeCommandPorts().ports.guardrails('/r');
	expect(() => runner('tool', ['-x'], undefined, {})).toThrow(
		'a Guardrails tool was run without a fake port: tool -x',
	);
});

describe('repoRoot', () => {
	// Каталог testkit, каким его ставит pnpm: по нему самому о репозитории сказать нечего.
	const installed = '/nowhere/node_modules/.pnpm/e/node_modules/@scope/engine/src';

	// Два workspace, один в другом: ближайший вверх от cwd — не любой из них.
	function workspace(): string {
		const root = mkdtempSync(join(tmpdir(), 'stack-workspace-'));
		for (const at of ['.', 'packages/nested']) put(root, join(at, 'pnpm-workspace.yaml'), '');
		put(root, 'packages/x/src/a.ts', '');
		put(root, 'packages/nested/src/a.ts', '');
		return root;
	}

	test.each(['/a/b/packages/engine/src', '/a/my_node_modules/packages/engine/src'])(
		'без каталога node_modules в пути — три уровня вверх, cwd не смотрится: %s',
		(dir) => {
			expect(repoRoot(dir, workspace())).toBe(join(dir, '..', '..', '..'));
		},
	);

	test.each(['.', 'packages/x', 'packages/x/src'])(
		'из node_modules — ближайший вверх от cwd каталог с pnpm-workspace.yaml: %s',
		(cwd) => {
			const root = workspace();
			expect(repoRoot(installed, join(root, cwd))).toBe(root);
		},
	);

	test('из node_modules вложенный workspace ближе внешнего', () => {
		const root = workspace();
		expect(repoRoot(installed, join(root, 'packages/nested/src'))).toBe(
			join(root, 'packages/nested'),
		);
	});

	test('из node_modules без pnpm-workspace.yaml выше cwd — ошибка, называющая cwd', () => {
		const cwd = mkdtempSync(join(tmpdir(), 'stack-no-workspace-'));
		expect(() => repoRoot(installed, cwd)).toThrow(
			new Error(`testkit: no pnpm-workspace.yaml above ${cwd}`),
		);
	});
});

test('ROOT из каталога пакета тот же, что из корня', () => {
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

test('testRepo согласен с каноном всех трёх видов файла: check молчит', () => {
	const canon = testCanon({
		files: [
			{ dest: 'verbatim.txt', content: 'v\n' },
			{ dest: 'seed.txt', content: 's\n', strategy: 'create-if-absent' },
			{ dest: 'AGENTS.md', content: 'text\n', strategy: 'block' },
		],
	});
	expect(check(testRepo(canon), canon, [])).toStrictEqual([]);
});
