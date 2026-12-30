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

test('a valid list passes, prefix defaults to an empty string', () => {
	const { prefix: _prefix, ...bare } = PIN;
	const other = { ...PIN, tool: 'setup', action: 'owner/setup-tool', input: 'tool-version' };
	expect(check({ pins: [bare, other] })).toStrictEqual({
		'action-input-pin': { pins: [{ ...bare, prefix: '' }, other] },
	});
});

test.each([
	['pins is not an array', { pins: {} }],
	['pins is an empty array', { pins: [] }],
	['pins is absent', {}],
])('%s: an error with the key path', (_name, params) => {
	fails(params, `"${AT}.pins" must be a non-empty array of objects`);
});

test('an extra top-level key and a non-object in the list', () => {
	fails({ pins: [PIN], other: 1 }, `"${AT}" has unknown key "other"`);
	fails({ pins: [PIN, 'x'] }, `"${AT}.pins[1]" must be an object`);
	fails({ pins: [{ ...PIN, extra: 1 }] }, `"${AT}.pins[0]" has unknown key "extra"`);
});

test.each(['1.10', 'v1.10.1', 'latest', '1.10.1.2', 1.101, ''])(
	'version %j is not N.N.N',
	(version) => {
		fails(
			{ pins: [{ ...PIN, version }] },
			`"${AT}.pins[0].version" must be a version of the form N.N.N`,
		);
	},
);

test('a missing version gives the same error', () => {
	const { version: _version, ...rest } = PIN;
	fails({ pins: [rest] }, `"${AT}.pins[0].version" must be a version of the form N.N.N`);
});

test.each(['v 1', 'v/', "'", 'v$', 1])(
	'prefix %j is not made of letters, digits and ".", "_", "-"',
	(prefix) => {
		fails(
			{ pins: [{ ...PIN, prefix }] },
			`"${AT}.pins[0].prefix" must hold only letters, digits, ".", "_" and "-"`,
		);
	},
);

test.each(['v', 'release-', 'a.b_c', ''])('prefix %j is valid', (prefix) => {
	expect(check({ pins: [{ ...PIN, prefix }] })['action-input-pin']?.pins[0]?.prefix).toBe(prefix);
});

test.each([
	['tool', 'two words', 'must be a non-empty string without whitespace'],
	['tool', '', 'must be a non-empty string without whitespace'],
	['action', 'owner/a@v1', 'must be an action name without a ref: no whitespace, no "@"'],
	['action', 'owner/a b', 'must be an action name without a ref: no whitespace, no "@"'],
	['input', 'a b', 'must be a non-empty string without whitespace'],
	['input', undefined, 'must be a non-empty string without whitespace'],
])('field %s = %j is an error', (key, value, text) => {
	fails({ pins: [{ ...PIN, [key]: value }] }, `"${AT}.pins[0].${key}" ${text}`);
});

test('a repeated action and input is an error naming both indexes, a different input or action is valid', () => {
	fails(
		{ pins: [PIN, { ...PIN, tool: 'again', version: '1.11.0' }] },
		`"${AT}.pins[1]" repeats "${AT}.pins[0]"`,
	);
	expect(() => check({ pins: [PIN, { ...PIN, input: 'cache' }] })).not.toThrow();
	expect(() => check({ pins: [PIN, { ...PIN, action: 'owner/other' }] })).not.toThrow();
});

const BUN_PIN = { ...PIN, tool: 'bun', action: 'oven-sh/setup-bun', input: 'bun-version' };

test('an input that toolchain-pin reads (built-in key) is a canon error', () => {
	fails(
		{ pins: [PIN, BUN_PIN] },
		`"${AT}.pins[1]" names the "bun-version" input, which "rules.toolchain-pin" already reads`,
		{ 'toolchain-pin': {} },
	);
});

test('an input from toolchain-pin sites with the same action and input is an error, with another action it is not', () => {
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

test('without toolchain-pin in the settings the same pin is valid', () => {
	expect(check({ pins: [BUN_PIN] })['action-input-pin']?.pins).toStrictEqual([BUN_PIN]);
});

test('an input named like an Object.prototype property does not count as a toolchain-pin input', () => {
	const pin = { ...PIN, input: 'toString' };
	expect(() => check({ pins: [pin] }, { 'toolchain-pin': {} })).not.toThrow();
	expect(() =>
		check({ pins: [{ ...pin, input: 'constructor' }] }, { 'toolchain-pin': {} }),
	).not.toThrow();
});
