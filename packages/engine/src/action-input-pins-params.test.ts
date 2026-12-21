import { expect, test } from 'bun:test';

import { checkRules } from './rule-settings.ts';

const PIN = {
	tool: 'foundry',
	action: 'foundry-rs/foundry-toolchain',
	input: 'version',
	prefix: 'v',
	version: '1.10.1',
} as const;
const AT = 'rules.action-input-pin';
const check = (params: unknown, others: Record<string, unknown> = {}) =>
	checkRules({ 'action-input-pin': params, ...others });
const fails = (params: unknown, text: string, others: Record<string, unknown> = {}) => {
	expect(() => check(params, others)).toThrow(`canon settings: ${text}`);
};

test('годный список проходит, prefix по умолчанию — пустая строка', () => {
	const { prefix: _prefix, ...bare } = PIN;
	const other = { ...PIN, tool: 'setup', action: 'owner/setup-tool', input: 'tool-version' };
	expect(check({ pins: [bare, other] })).toStrictEqual({
		'action-input-pin': { pins: [{ ...bare, prefix: '' }, other] },
	});
});

test.each([
	['pins — не массив', { pins: {} }],
	['pins — пустой массив', { pins: [] }],
	['pins нет', {}],
])('%s — ошибка с путём ключа', (_name, params) => {
	fails(params, `"${AT}.pins" must be a non-empty array of objects`);
});

test('лишний ключ верхнего уровня и не объект в списке', () => {
	fails({ pins: [PIN], other: 1 }, `"${AT}" has unknown key "other"`);
	fails({ pins: [PIN, 'x'] }, `"${AT}.pins[1]" must be an object`);
	fails({ pins: [{ ...PIN, extra: 1 }] }, `"${AT}.pins[0]" has unknown key "extra"`);
});

test.each(['1.10', 'v1.10.1', 'latest', '1.10.1.2', 1.101, ''])(
	'version %j — не N.N.N',
	(version) => {
		fails(
			{ pins: [{ ...PIN, version }] },
			`"${AT}.pins[0].version" must be a version of the form N.N.N`,
		);
	},
);

test('version отсутствует — та же ошибка', () => {
	const { version: _version, ...rest } = PIN;
	fails({ pins: [rest] }, `"${AT}.pins[0].version" must be a version of the form N.N.N`);
});

test.each(['v 1', 'v/', "'", 'v$', 1])('prefix %j — не из букв, цифр и ".", "_", "-"', (prefix) => {
	fails(
		{ pins: [{ ...PIN, prefix }] },
		`"${AT}.pins[0].prefix" must hold only letters, digits, ".", "_" and "-"`,
	);
});

test.each(['v', 'release-', 'a.b_c', ''])('prefix %j законен', (prefix) => {
	expect(check({ pins: [{ ...PIN, prefix }] })['action-input-pin']?.pins[0]?.prefix).toBe(prefix);
});

test.each([
	['tool', 'two words', 'must be a non-empty string without whitespace'],
	['tool', '', 'must be a non-empty string without whitespace'],
	['action', 'owner/a@v1', 'must be an action name without a ref: no whitespace, no "@"'],
	['action', 'owner/a b', 'must be an action name without a ref: no whitespace, no "@"'],
	['input', 'a b', 'must be a non-empty string without whitespace'],
	['input', undefined, 'must be a non-empty string without whitespace'],
])('поле %s = %j — ошибка', (key, value, text) => {
	fails({ pins: [{ ...PIN, [key]: value }] }, `"${AT}.pins[0].${key}" ${text}`);
});

test('повтор action и input — ошибка с обоими индексами, другой input или action законен', () => {
	fails(
		{ pins: [PIN, { ...PIN, tool: 'again', version: '1.11.0' }] },
		`"${AT}.pins[1]" repeats "${AT}.pins[0]"`,
	);
	expect(() => check({ pins: [PIN, { ...PIN, input: 'cache' }] })).not.toThrow();
	expect(() => check({ pins: [PIN, { ...PIN, action: 'owner/other' }] })).not.toThrow();
});

const BUN_PIN = { ...PIN, tool: 'bun', action: 'oven-sh/setup-bun', input: 'bun-version' };

test('вход, который читает toolchain-pin (встроенный ключ), — ошибка канона', () => {
	fails(
		{ pins: [PIN, BUN_PIN] },
		`"${AT}.pins[1]" names the "bun-version" input, which "rules.toolchain-pin" already reads`,
		{ 'toolchain-pin': {} },
	);
});

test('вход из sites toolchain-pin с тем же action и input — ошибка, с другим action — нет', () => {
	const site = { kind: 'action-input', tool: 'uv', action: PIN.action, input: 'version' };
	fails(
		{ pins: [PIN] },
		`"${AT}.pins[0]" names the "version" input, which "rules.toolchain-pin" already reads`,
		{ 'toolchain-pin': { sites: [site] } },
	);
	expect(() =>
		check({ pins: [PIN] }, { 'toolchain-pin': { sites: [{ ...site, action: 'owner/other' }] } }),
	).not.toThrow();
	expect(() =>
		check({ pins: [PIN] }, { 'toolchain-pin': { sites: [{ ...site, input: 'cache' }] } }),
	).not.toThrow();
});

test('без toolchain-pin в настройках тот же pin законен', () => {
	expect(check({ pins: [BUN_PIN] })['action-input-pin']?.pins).toStrictEqual([BUN_PIN]);
});

test('вход с именем свойства Object.prototype не считается входом toolchain-pin', () => {
	const pin = { ...PIN, input: 'toString' };
	expect(() => check({ pins: [pin] }, { 'toolchain-pin': {} })).not.toThrow();
	expect(() =>
		check({ pins: [{ ...pin, input: 'constructor' }] }, { 'toolchain-pin': {} }),
	).not.toThrow();
});
