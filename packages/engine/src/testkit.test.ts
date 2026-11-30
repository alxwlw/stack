import { expect, test } from 'bun:test';

import { fakeGuardrailRunner } from './testkit.ts';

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
