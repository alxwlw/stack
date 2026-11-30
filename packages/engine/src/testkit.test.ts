import { existsSync } from 'node:fs';

import { expect, test } from 'bun:test';

import { fakeGuardrailRunner, testEnv, withTmpRoot } from './testkit.ts';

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
