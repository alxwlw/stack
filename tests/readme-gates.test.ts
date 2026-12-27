import { expect, test } from 'bun:test';

import { inputs, section } from './testkit-readme.ts';

// Таблица входов раздела «Gates» README сверяется с самим workflow; пример вызова — в cross-readme-gates.test.ts.

test('README: таблица входов gates.yml — ровно входы workflow, по порядку, с их умолчаниями', () => {
	const rows = section()
		.split('\n')
		.filter((line) => line.startsWith('|'))
		.slice(2)
		.map((row) =>
			row
				.split('|')
				.slice(1, 3)
				.map((cell) => cell.trim()),
		);
	const expected = Object.entries(inputs()).map(([name, spec]) => [
		`\`${name}\``,
		spec.default === '' ? 'empty' : `\`${String(spec.default)}\``,
	]);
	expect(rows).toStrictEqual(expected);
});
