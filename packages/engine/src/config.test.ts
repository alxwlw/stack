import { expect, test } from 'bun:test';

import { readStackConfig, StackConfigError, stackConfigSchema } from './config.ts';
import { SUPPRESSIBLE } from './exceptions.ts';
import { repoDir } from './testkit.ts';
import { ACME_SETTINGS, TEST_SETTINGS } from './testkit-sources.ts';

test('reads the profile, groups and exceptions without tripping over comments', () => {
	const dir = repoDir({
		'.stack.jsonc': `{
		// the repository profile
		"profile": "app",
		"with": ["libs"],
		"exceptions": [{ "catalog": "libs", "name": "react", "reason": "migration" }]
	}`,
	});
	const cfg = readStackConfig(dir, TEST_SETTINGS);
	expect(cfg.profile).toBe('app');
	expect(cfg.with).toEqual(['libs']);
	expect(cfg.exceptions[0]?.name).toBe('react');
});

test('by default groups and exceptions are empty', () => {
	const cfg = readStackConfig(repoDir({ '.stack.jsonc': '{ "profile": "ops" }' }), TEST_SETTINGS);
	expect(cfg.with).toEqual([]);
	expect(cfg.exceptions).toEqual([]);
});

test('an unknown profile is an error', () => {
	expect(() =>
		readStackConfig(repoDir({ '.stack.jsonc': '{ "profile": "python" }' }), TEST_SETTINGS),
	).toThrow(StackConfigError);
});

test('an exception without reason is an error', () => {
	const dir = repoDir({
		'.stack.jsonc': '{ "profile": "app", "exceptions": [{ "file": ".editorconfig" }] }',
	});
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(/reason/);
});

test('a null exception in the array is a StackConfigError, not a raw TypeError', () => {
	const dir = repoDir({ '.stack.jsonc': '{ "profile": "app", "exceptions": [null] }' });
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('an exception on both a file and a catalog entry is an error', () => {
	const dir = repoDir({
		'.stack.jsonc':
			'{ "profile": "app", "exceptions": [{ "file": ".editorconfig", "catalog": "dev", "name": "oxlint", "reason": "x" }] }',
	});
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('a missing file is an error with an init hint', () => {
	const dir = repoDir({});
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(/stack init/);
});

test('exception: file and catalog without name is an error', () => {
	const dir = repoDir({
		'.stack.jsonc':
			'{ "profile": "app", "exceptions": [{ "file": ".editorconfig", "catalog": "dev", "reason": "x" }] }',
	});
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('exception: file and name without catalog is an error', () => {
	const dir = repoDir({
		'.stack.jsonc':
			'{ "profile": "app", "exceptions": [{ "file": ".editorconfig", "name": "oxlint", "reason": "x" }] }',
	});
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('exception: catalog alone, without file or name, is an error', () => {
	const dir = repoDir({
		'.stack.jsonc': '{ "profile": "app", "exceptions": [{ "catalog": "dev", "reason": "x" }] }',
	});
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('unreadable JSONC is an error', () => {
	const dir = repoDir({ '.stack.jsonc': '{ "profile": "app", ' });
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('"with" that is not an array of strings is an error', () => {
	const dir = repoDir({ '.stack.jsonc': '{ "profile": "app", "with": "libs" }' });
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('"exceptions" that is not an array is an error', () => {
	const dir = repoDir({ '.stack.jsonc': '{ "profile": "app", "exceptions": {} }' });
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('exception: file and an empty catalog is an error', () => {
	const dir = repoDir({
		'.stack.jsonc':
			'{ "profile": "app", "exceptions": [{ "file": "x", "catalog": "", "reason": "r" }] }',
	});
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('exception: file and an empty name is an error', () => {
	const dir = repoDir({
		'.stack.jsonc':
			'{ "profile": "app", "exceptions": [{ "file": "x", "name": "", "reason": "r" }] }',
	});
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('exception: an empty file is an error', () => {
	const dir = repoDir({
		'.stack.jsonc': '{ "profile": "app", "exceptions": [{ "file": "", "reason": "r" }] }',
	});
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('exception: catalog and an empty name is an error', () => {
	const dir = repoDir({
		'.stack.jsonc':
			'{ "profile": "app", "exceptions": [{ "catalog": "dev", "name": "", "reason": "r" }] }',
	});
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

test('exception: name alone, without file or catalog, is an error', () => {
	const dir = repoDir({
		'.stack.jsonc': '{ "profile": "app", "exceptions": [{ "name": "oxlint", "reason": "r" }] }',
	});
	expect(() => readStackConfig(dir, TEST_SETTINGS)).toThrow(StackConfigError);
});

function configError(text: string): Error {
	try {
		readStackConfig(repoDir({ '.stack.jsonc': text }), TEST_SETTINGS);
	} catch (error) {
		return error as Error;
	}
	throw new Error('readStackConfig did not throw');
}

const KEYS = '$schema, profile, with, exceptions';

// Each row is an input that the config schema forbids: the reader must reject it by the same rule.
const rejected: [string, string, string][] = [
	[
		'a typo in a top-level key',
		'{ "profile": "app", "wiht": ["libs"], "extra": 1 }',
		`.stack.jsonc: unknown key "wiht", expected one of: ${KEYS}`,
	],
	[
		'a key differs in case',
		'{ "Profile": "app" }',
		`.stack.jsonc: unknown key "Profile", expected one of: ${KEYS}`,
	],
	[
		// jsonc-parser's parse writes obj['__proto__'] = value: an object replaces the prototype, a scalar is lost.
		'a __proto__ key with an object',
		'{ "profile": "app", "__proto__": { "with": ["libs"] } }',
		`.stack.jsonc: unknown key "__proto__", expected one of: ${KEYS}`,
	],
	[
		'a __proto__ key with a scalar',
		'{ "profile": "app", "__proto__": 5 }',
		`.stack.jsonc: unknown key "__proto__", expected one of: ${KEYS}`,
	],
	[
		'__proto__ is the only key',
		'{ "__proto__": { "profile": "app" } }',
		`.stack.jsonc: unknown key "__proto__", expected one of: ${KEYS}`,
	],
	[
		'a key with a line break stays on one line of the message',
		'{ "profile": "app", "a\\nb": 1 }',
		`.stack.jsonc: unknown key "a\\nb", expected one of: ${KEYS}`,
	],
	[
		'an exception with a __proto__ key',
		'{ "profile": "app", "exceptions": [{ "file": "a", "reason": "r", "__proto__": {} }] }',
		'.stack.jsonc: exception has unknown key "__proto__", expected one of: file, catalog, name, rule, reason: {"file":"a","reason":"r","__proto__":{}}',
	],
	[
		'an exception with an extra key',
		'{ "profile": "app", "exceptions": [{ "file": "a", "reason": "r", "note": "x" }] }',
		'.stack.jsonc: exception has unknown key "note", expected one of: file, catalog, name, rule, reason: {"file":"a","reason":"r","note":"x"}',
	],
	[
		'reason is a number',
		'{ "profile": "app", "exceptions": [{ "file": "a", "reason": 5 }] }',
		'.stack.jsonc: exception "reason" must be a non-empty string: {"file":"a","reason":5}',
	],
	[
		'a typo in rule',
		'{ "profile": "app", "exceptions": [{ "file": "a", "rule": "catalog-drfit", "reason": "r" }] }',
		`.stack.jsonc: exception "rule" must be one of: ${SUPPRESSIBLE.join(', ')}: ${JSON.stringify({ file: 'a', rule: 'catalog-drfit', reason: 'r' })}`,
	],
	[
		'a rule that an exception cannot hold',
		'{ "profile": "app", "exceptions": [{ "file": "a", "rule": "engines-node", "reason": "r" }] }',
		`.stack.jsonc: exception "rule" must be one of: ${SUPPRESSIBLE.join(', ')}: ${JSON.stringify({ file: 'a', rule: 'engines-node', reason: 'r' })}`,
	],
	[
		'rule is a number',
		'{ "profile": "app", "exceptions": [{ "file": "a", "rule": 1, "reason": "r" }] }',
		`.stack.jsonc: exception "rule" must be one of: ${SUPPRESSIBLE.join(', ')}: ${JSON.stringify({ file: 'a', rule: 1, reason: 'r' })}`,
	],
	[
		'rule is an empty string',
		'{ "profile": "app", "exceptions": [{ "file": "a", "rule": "", "reason": "r" }] }',
		`.stack.jsonc: exception "rule" must be one of: ${SUPPRESSIBLE.join(', ')}: ${JSON.stringify({ file: 'a', rule: '', reason: 'r' })}`,
	],
	[
		'rule — null',
		'{ "profile": "app", "exceptions": [{ "file": "a", "rule": null, "reason": "r" }] }',
		`.stack.jsonc: exception "rule" must be one of: ${SUPPRESSIBLE.join(', ')}: ${JSON.stringify({ file: 'a', rule: null, reason: 'r' })}`,
	],
	[
		'a bad rule and no address: the text is about rule, not the address',
		'{ "profile": "app", "exceptions": [{ "rule": "nope", "reason": "r" }] }',
		`.stack.jsonc: exception "rule" must be one of: ${SUPPRESSIBLE.join(', ')}: ${JSON.stringify({ rule: 'nope', reason: 'r' })}`,
	],
	[
		'$schema is not a string',
		'{ "$schema": 1, "profile": "app" }',
		'.stack.jsonc: "$schema" must be a string',
	],
	[
		'the top level is an array',
		'[{ "profile": "app" }]',
		'.stack.jsonc: top level must be an object',
	],
	['the top level is a string', '"app"', '.stack.jsonc: top level must be an object'],
	['the top level is null', 'null', '.stack.jsonc: top level must be an object'],
	[
		'the exception is a string',
		'{ "profile": "app", "exceptions": ["a"] }',
		'.stack.jsonc: exception must be an object: "a"',
	],
	[
		'with — null',
		'{ "profile": "app", "with": null }',
		'.stack.jsonc: "with" must be an array of strings',
	],
	[
		'exceptions — null',
		'{ "profile": "app", "exceptions": null }',
		'.stack.jsonc: "exceptions" must be an array',
	],
];

test.each(rejected)('the reader rejects: %s', (_name, text, message) => {
	const error = configError(text);
	expect(error).toBeInstanceOf(StackConfigError);
	expect(error.message).toBe(message);
});

test('a valid rule reaches the configuration, the schema lists the same codes', () => {
	const dir = repoDir({
		'.stack.jsonc':
			'{ "profile": "app", "exceptions": [{ "file": "a", "rule": "action-input-pin", "reason": "r" }] }',
	});
	expect(readStackConfig(dir, TEST_SETTINGS).exceptions).toStrictEqual([
		{ file: 'a', rule: 'action-input-pin', reason: 'r' },
	]);
	const schema = stackConfigSchema(TEST_SETTINGS, []) as {
		properties: { exceptions: { items: { properties: { rule: { enum: string[] } } } } };
	};
	expect(schema.properties.exceptions.items.properties.rule.enum).toStrictEqual([...SUPPRESSIBLE]);
});

test('a $schema string is accepted and does not reach the configuration', () => {
	const dir = repoDir({
		'.stack.jsonc': '{ "$schema": "./node_modules/@test/stack/schema.json", "profile": "app" }',
	});
	expect(readStackConfig(dir, TEST_SETTINGS)).toEqual({
		profile: 'app',
		with: [],
		exceptions: [],
	});
});

test('stackConfigSchema: the group enum is the passed list as is', () => {
	const schema = stackConfigSchema(TEST_SETTINGS, ['b', 'a']) as {
		properties: { with: { items: { enum: string[] } } };
	};
	expect(schema.properties.with.items.enum).toEqual(['b', 'a']);
});

test('readStackConfig reads the file named by the canon settings', () => {
	const dir = repoDir({
		'.acme.jsonc': '{ "profile": "chain" }',
		'.stack.jsonc': '{ "profile": "app" }',
	});
	expect(readStackConfig(dir, ACME_SETTINGS)).toStrictEqual({
		profile: 'chain',
		with: [],
		exceptions: [],
	});
});

test('messages name the file, the command and the canon profiles', () => {
	expect(() => readStackConfig(repoDir({}), ACME_SETTINGS)).toThrow(
		'.acme.jsonc not found. Create it: acme init --profile <profile>',
	);
	const dir = repoDir({ '.acme.jsonc': '{ "profile": "app" }' });
	expect(() => readStackConfig(dir, ACME_SETTINGS)).toThrow(
		'.acme.jsonc: profile="app", expected one of: web, chain',
	);
	const extra = repoDir({ '.acme.jsonc': '{ "profile": "web", "wiht": [] }' });
	expect(() => readStackConfig(extra, ACME_SETTINGS)).toThrow('.acme.jsonc: unknown key "wiht"');
});

test('the schema is built from the canon settings', () => {
	const schema = stackConfigSchema(ACME_SETTINGS, ['x']);
	const props = schema.properties as Record<string, { enum?: string[]; description?: string }>;
	expect(schema.title).toBe('acme config (.acme.jsonc)');
	expect(props.profile?.enum).toStrictEqual(['web', 'chain']);
	expect(props.exceptions?.description).toContain('`acme check`');
	expect(props.exceptions?.description).toContain('`acme sync`');
	expect(props.exceptions?.description).not.toContain('stack');
});

test.each([
	[{}, 'Opt-in canon groups.'],
	[
		{ a: 'A.', b: 'B.' },
		'Opt-in canon groups. "a" is deprecated and does nothing: A. "b" is deprecated and does nothing: B.',
	],
])(
	'schema: the description of with is built from deprecatedGroups %j',
	(deprecatedGroups, text) => {
		const schema = stackConfigSchema({ ...TEST_SETTINGS, deprecatedGroups }, ['peers']) as {
			properties: { with: { description: string } };
		};
		expect(schema.properties.with.description).toBe(text);
	},
);
