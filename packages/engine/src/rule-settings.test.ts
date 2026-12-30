import { expect, test } from 'bun:test';

import { checkDeprecatedGroups, checkGroups, checkRules } from './rule-settings.ts';

test('groups: names from RULE_GROUPS in settings order, an empty list is legal', () => {
	expect(checkGroups(['repo-rules', 'peers'])).toStrictEqual(['repo-rules', 'peers']);
	expect(checkGroups([])).toStrictEqual([]);
});

test.each([
	['x', '"groups" must be an array of rule group names'],
	[[1], '"groups" must be an array of rule group names'],
	[
		['peer'],
		'"groups" has unknown rule group "peer", expected one of: guardrails, peers, repo-rules',
	],
	[['peers', 'peers'], '"groups" lists "peers" twice'],
])('groups %j is a canon package error', (raw, text) => {
	expect(() => checkGroups(raw)).toThrow(`canon settings: ${text}`);
});

test('deprecatedGroups: name → reason, an empty object is legal', () => {
	expect(checkDeprecatedGroups({ renovate: 'why' }, ['peers'])).toStrictEqual({ renovate: 'why' });
	expect(checkDeprecatedGroups({}, [])).toStrictEqual({});
});

test.each([
	[[], '"deprecatedGroups" must be an object of group name → reason'],
	[{ renovate: '' }, '"deprecatedGroups.renovate" must be a non-empty string'],
	[{ renovate: 1 }, '"deprecatedGroups.renovate" must be a non-empty string'],
	[{ peers: 'x' }, '"deprecatedGroups" names "peers", which the canon also offers'],
])('deprecatedGroups %j is a canon package error', (raw, text) => {
	expect(() => checkDeprecatedGroups(raw, ['peers'])).toThrow(`canon settings: ${text}`);
});

test('deprecatedGroups: an empty group name is an error', () => {
	expect(() => checkDeprecatedGroups({ '': 'x' }, [])).toThrow(
		'canon settings: "deprecatedGroups" has an empty group name',
	);
});

test('renovate-preset: moved is returned as is, without it there is no key', () => {
	// A quote and a backslash are legal in a former address: only the new one is inserted into the config.
	const moved = { old: 'new', 'old-night': 'new-night', "a'b\\c": 'new' };
	const raw = { 'renovate-preset': { preset: 'new', moved } };
	expect(checkRules(raw)).toStrictEqual(raw);
	expect(checkRules({ 'renovate-preset': { preset: 'new' } })).toStrictEqual({
		'renovate-preset': { preset: 'new' },
	});
});

const MOVED_SHAPE =
	'"rules.renovate-preset.moved" must be a non-empty object of former address → new address';
const MOVED_STRINGS = '"rules.renovate-preset.moved" must hold non-empty strings';
const MOVED_UNSAFE =
	'"rules.renovate-preset.moved" entry "old" leads to an address with a quote, a backslash or a control character';

test.each([
	[[], MOVED_SHAPE],
	['x', MOVED_SHAPE],
	[null, MOVED_SHAPE],
	[{}, MOVED_SHAPE],
	[{ old: '' }, MOVED_STRINGS],
	[{ '': 'new' }, MOVED_STRINGS],
	[{ old: 1 }, MOVED_STRINGS],
	[{ old: "a'b" }, MOVED_UNSAFE],
	[{ old: 'a"b' }, MOVED_UNSAFE],
	[{ old: 'a\\b' }, MOVED_UNSAFE],
	[{ old: 'a\nb' }, MOVED_UNSAFE],
	// Order of checks: an unusable address is reported before the current preset among the former ones and before a chain.
	[{ old: "a'b", new: 'x' }, MOVED_UNSAFE],
	[{ other: 'old', old: "a'b" }, MOVED_UNSAFE],
	[
		{ new: 'x' },
		'"rules.renovate-preset.moved" names the current preset "new" as a former address',
	],
	[
		{ a: 'b', b: 'c' },
		'"rules.renovate-preset.moved" entry "a" leads to another former address "b"',
	],
	[{ a: 'a' }, '"rules.renovate-preset.moved" entry "a" leads to another former address "a"'],
])('renovate-preset: moved %j is a canon package error', (moved, text) => {
	expect(() => checkRules({ 'renovate-preset': { preset: 'new', moved } })).toThrow(
		`canon settings: ${text}`,
	);
});

test('rules: enabled rules with parameters as is, an empty object is legal', () => {
	const raw = { 'inline-version': {}, 'renovate-preset': { preset: 'github>acme/canon#v3' } };
	expect(checkRules(raw)).toStrictEqual(raw);
	expect(checkRules({})).toStrictEqual({});
	const moon = { 'moon-default-branch': { branch: 'trunk', reason: 'the branch acme CI runs on' } };
	expect(checkRules(moon)).toStrictEqual(moon);
});

const MOON_BRANCH =
	'"rules.moon-default-branch.branch" must be a branch name: non-empty, without whitespace';
const MOON_REASON = '"rules.moon-default-branch.reason" must be a non-empty string';

test.each([
	[[], '"rules" must be an object'],
	[
		{ 'inline-versions': {} },
		'"rules" has unknown rule "inline-versions", expected one of: action-input-pin, canon-not-extended, catalog-source, dependabot-config, engines-node, inline-version, moon-default-branch, moon-toolchain-version, moon-v1-toolchain, package-manager, release-age, release-age-exclude, renovate-preset, toolchain-pin',
	],
	[{ 'inline-version': true }, '"rules.inline-version" must be an object'],
	[{ 'inline-version': null }, '"rules.inline-version" must be an object'],
	[{ 'inline-version': [] }, '"rules.inline-version" must be an object'],
	[{ 'inline-version': { x: 1 } }, '"rules.inline-version" has unknown key "x"'],
	[{ 'renovate-preset': {} }, '"rules.renovate-preset.preset" must be a non-empty string'],
	[
		{ 'renovate-preset': { preset: '' } },
		'"rules.renovate-preset.preset" must be a non-empty string',
	],
	[{ 'renovate-preset': { preset: 'p', x: 1 } }, '"rules.renovate-preset" has unknown key "x"'],
	[{ 'moon-default-branch': { branch: '', reason: 'r' } }, MOON_BRANCH],
	[{ 'moon-default-branch': { branch: 'my main', reason: 'r' } }, MOON_BRANCH],
	[{ 'moon-default-branch': {} }, MOON_BRANCH],
	[{ 'moon-default-branch': { branch: 'main' } }, MOON_REASON],
	[{ 'moon-default-branch': { branch: 'main', reason: '' } }, MOON_REASON],
	[
		{ 'moon-default-branch': { branch: 'main', reason: 'r', x: 1 } },
		'"rules.moon-default-branch" has unknown key "x"',
	],
])('rules %j is a canon package error', (raw, text) => {
	expect(() => checkRules(raw)).toThrow(`canon settings: ${text}`);
});

const seeds = (raw: unknown) => checkRules({ 'canon-not-extended': { seeds: raw } });
const AT = '"rules.canon-not-extended.seeds"';

test('seeds: gitleaks, json-extends and module-import as is', () => {
	const raw = {
		'.gitleaks.toml': { kind: 'gitleaks' },
		'.oxlintrc.json': { kind: 'json-extends', package: '@acme/lint', message: 'extend @acme/lint' },
		'oxlint.config.ts': {
			kind: 'module-import',
			package: '@acme/lint',
			message: 'import @acme/lint',
		},
	} as const;
	expect(seeds(raw)).toStrictEqual({ 'canon-not-extended': { seeds: raw } });
});

test.each([
	[{}, `${AT} must be a non-empty object of dest → seed`],
	[[], `${AT} must be a non-empty object of dest → seed`],
	[{ a: 'gitleaks' }, `${AT} entry "a" must be an object`],
	[
		{ a: { kind: 'toml' } },
		`${AT} entry "a" has "kind" outside: gitleaks, json-extends, module-import`,
	],
	[{ a: { kind: 'gitleaks', package: 'x' } }, `${AT} entry "a" has unknown key "package"`],
	[
		{ a: { kind: 'json-extends', package: '@acme/lint/', message: 'm' } },
		`${AT} entry "a" has "package" that is not a package name: "@acme/lint/"`,
	],
	[
		{ a: { kind: 'json-extends', package: '', message: 'm' } },
		`${AT} entry "a" has "package" that is not a package name: ""`,
	],
	[
		{ a: { kind: 'json-extends', package: '@acme/my lint', message: 'm' } },
		`${AT} entry "a" has "package" that is not a package name: "@acme/my lint"`,
	],
	[
		{ a: { kind: 'json-extends', package: '@acme/lint' } },
		`${AT} entry "a" needs a non-empty "message"`,
	],
	[
		{ a: { kind: 'json-extends', package: '@acme/lint', message: '' } },
		`${AT} entry "a" needs a non-empty "message"`,
	],
	[
		{ a: { kind: 'json-extends', package: '@acme/lint', message: 'm', x: 1 } },
		`${AT} entry "a" has unknown key "x"`,
	],
	[
		{ a: { kind: 'module-import', package: '@acme/lint/', message: 'm' } },
		`${AT} entry "a" has "package" that is not a package name: "@acme/lint/"`,
	],
	[
		{ a: { kind: 'module-import', package: '', message: 'm' } },
		`${AT} entry "a" has "package" that is not a package name: ""`,
	],
	[
		{ a: { kind: 'module-import', package: '@acme/lint' } },
		`${AT} entry "a" needs a non-empty "message"`,
	],
	[
		{ a: { kind: 'module-import', package: '@acme/lint', message: '' } },
		`${AT} entry "a" needs a non-empty "message"`,
	],
	[
		{ a: { kind: 'module-import', package: '@acme/lint', message: 'm', x: 1 } },
		`${AT} entry "a" has unknown key "x"`,
	],
])('seeds %j is a canon package error', (raw, text) => {
	expect(() => seeds(raw)).toThrow(`canon settings: ${text}`);
});

test('canon-not-extended without seeds or with an extra key is a canon package error', () => {
	expect(() => checkRules({ 'canon-not-extended': {} })).toThrow(
		`canon settings: ${AT} must be a non-empty object of dest → seed`,
	);
	expect(() => checkRules({ 'canon-not-extended': { seeds: {}, x: 1 } })).toThrow(
		'canon settings: "rules.canon-not-extended" has unknown key "x"',
	);
});

test('deprecatedGroups: the name __proto__ from JSON stays an own key and is not lost', () => {
	const out = checkDeprecatedGroups(JSON.parse('{"__proto__": "x"}'), []);
	expect(Object.hasOwn(out, '__proto__')).toBe(true);
	expect(Object.getOwnPropertyDescriptor(out, '__proto__')?.value).toBe('x');
});

test('release-age: minutes, a whole number of minutes above zero, is returned as is', () => {
	const raw = { 'release-age': { minutes: 1440 } };
	expect(checkRules(raw)).toStrictEqual(raw);
});

test.each([[{}], [{ minutes: 0 }], [{ minutes: -1 }], [{ minutes: 1.5 }], [{ minutes: '1440' }]])(
	'release-age %j is a canon package error',
	(params) => {
		expect(() => checkRules({ 'release-age': params })).toThrow(
			'canon settings: "rules.release-age.minutes" must be a whole number of minutes above zero',
		);
	},
);

test('release-age with an extra key is a canon package error', () => {
	expect(() => checkRules({ 'release-age': { minutes: 1440, x: 1 } })).toThrow(
		'canon settings: "rules.release-age" has unknown key "x"',
	);
});

test('catalog-source: it has no parameters, an extra key is a canon package error', () => {
	expect(checkRules({ 'catalog-source': {} })).toStrictEqual({ 'catalog-source': {} });
	expect(() => checkRules({ 'catalog-source': { x: 1 } })).toThrow(
		'canon settings: "rules.catalog-source" has unknown key "x"',
	);
});
