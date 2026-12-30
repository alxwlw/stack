import { expect, test } from 'bun:test';

import { canonFor, pinOf, readCanonSource } from './canon.ts';
import type { CanonSettings } from './canon-settings.ts';
import type { StackConfig } from './config.ts';
import { GROUP_PINS, RULE_PINS } from './rule-settings.ts';
import { repoDir } from './testkit.ts';
import { pinFree, rulesWithout, TEST_PACKAGE_JSON, TEST_SETTINGS } from './testkit-sources.ts';

interface Prototools {
	appliesTo: string[];
	group?: string;
	content: string;
}

// canon/ on disk: settings and .prototools entries (file files/p<i>), no other files.
function pinCanon(settings: CanonSettings, prototools: Prototools[] = []) {
	const files: Record<string, string> = {};
	const entries = prototools.map((p, i) => {
		files[`files/p${i}`] = p.content;
		return { src: `files/p${i}`, dest: '.prototools', appliesTo: p.appliesTo, group: p.group };
	});
	const dir = repoDir({
		'settings.json': JSON.stringify(settings),
		'manifest.json': JSON.stringify({ files: entries }),
		'catalogs.json': '{ "dev": {} }',
		...files,
	});
	return readCanonSource({ dir, manifest: TEST_PACKAGE_JSON });
}

const NO_PINS = pinFree({ ...TEST_SETTINGS, rules: rulesWithout('canon-not-extended') });

const ALL = ['app', 'sol', 'ops'];

const BOTH = 'node = "26.8.1"\npnpm = "11.15.0"\n';

const cfg = (profile: StackConfig['profile'] = 'app'): StackConfig => ({
	profile,
	with: [],
	exceptions: [],
});

const NEEDS = (key: string, p: string) =>
	`canon settings: ${key} needs the pins of the canon's .prototools, and no manifest entry outside a group writes .prototools for profile "${p}"`;

test('RULE_PINS and GROUP_PINS: what a rule and a group need from .prototools', () => {
	expect(RULE_PINS).toStrictEqual({
		'release-age': null,
		'release-age-exclude': null,
		'package-manager': ['pnpm'],
		'inline-version': null,
		'catalog-source': null,
		'engines-node': ['node'],
		'renovate-preset': null,
		'dependabot-config': null,
		'canon-not-extended': null,
		'moon-toolchain-version': [],
		'moon-v1-toolchain': null,
		'moon-default-branch': null,
		'toolchain-pin': [],
		'action-input-pin': null,
	});
	expect(GROUP_PINS).toStrictEqual({ peers: null, 'repo-rules': null, guardrails: [] });
});

test('a canon without .prototools and without rules with pins is a valid canon with empty pins', () => {
	expect(canonFor(pinCanon(NO_PINS), cfg()).pins).toStrictEqual({});
});

test.each(['engines-node', 'package-manager', 'toolchain-pin', 'moon-toolchain-version'] as const)(
	'a canon without .prototools enabling %s is a canon package error with the rule key',
	(name) => {
		expect(() => pinCanon({ ...NO_PINS, rules: { ...NO_PINS.rules, [name]: {} } })).toThrow(
			NEEDS(`"rules.${name}"`, 'app'),
		);
	},
);

test('a canon without .prototools offering guardrails is a canon package error with the groups key', () => {
	expect(() => pinCanon({ ...NO_PINS, groups: ['guardrails'] })).toThrow(
		NEEDS('"groups" offers "guardrails", which', 'app'),
	);
});

test('.prototools missing for some profile or present only in a group: the error names the profile', () => {
	const toolchain = { ...NO_PINS, rules: { ...NO_PINS.rules, 'toolchain-pin': {} } };
	expect(() => pinCanon(toolchain, [{ appliesTo: ['app'], content: BOTH }])).toThrow(
		NEEDS('"rules.toolchain-pin"', 'sol'),
	);
	expect(() => pinCanon(toolchain, [{ appliesTo: ALL, group: 'g', content: BOTH }])).toThrow(
		NEEDS('"rules.toolchain-pin"', 'app'),
	);
	expect(
		canonFor(pinCanon(toolchain, [{ appliesTo: ALL, content: BOTH }]), cfg('ops')).pins,
	).toStrictEqual({
		node: '26.8.1',
		pnpm: '11.15.0',
	});
});

test('engines-node without the node pin, package-manager without the pnpm pin: an error with the pin name', () => {
	const on = (name: 'engines-node' | 'package-manager') => ({
		...NO_PINS,
		rules: { ...NO_PINS.rules, [name]: {} },
	});
	expect(() =>
		pinCanon(on('engines-node'), [{ appliesTo: ALL, content: 'pnpm = "11.15.0"\n' }]),
	).toThrow(
		`canon settings: "rules.engines-node" needs the "node" pin, and the canon's .prototools for profile "app" has none`,
	);
	expect(() =>
		pinCanon(on('package-manager'), [{ appliesTo: ALL, content: 'node = "26.8.1"\n' }]),
	).toThrow(
		`canon settings: "rules.package-manager" needs the "pnpm" pin, and the canon's .prototools for profile "app" has none`,
	);
});

test('a pin present but empty counts as absent: the same error with the pin name', () => {
	const settings = { ...NO_PINS, rules: { ...NO_PINS.rules, 'engines-node': {} } };
	expect(() =>
		pinCanon(settings, [{ appliesTo: ALL, content: 'node = ""\npnpm = "11.15.0"\n' }]),
	).toThrow(
		`canon settings: "rules.engines-node" needs the "node" pin, and the canon's .prototools for profile "app" has none`,
	);
});

test('.prototools without node and pnpm is valid while no rule requires them', () => {
	const moon = {
		...NO_PINS,
		rules: { ...NO_PINS.rules, 'toolchain-pin': {}, 'moon-toolchain-version': {} },
	};
	const source = pinCanon(moon, [{ appliesTo: ALL, content: 'bun = "1.3.0"\n' }]);
	expect(canonFor(source, cfg()).pins).toStrictEqual({ bun: '1.3.0' });
});

test('check order is RULE_NAMES, then groups; profiles follow the settings, not the keys', () => {
	const rules = { 'toolchain-pin': {}, ...NO_PINS.rules, 'engines-node': {} };
	expect(() => pinCanon({ ...NO_PINS, rules, groups: ['guardrails'] })).toThrow(
		NEEDS('"rules.engines-node"', 'app'),
	);
	const profiles: CanonSettings = {
		...NO_PINS,
		profiles: ['ops', 'app'],
		groups: ['guardrails'],
	};
	expect(() => pinCanon(profiles)).toThrow(NEEDS('"groups" offers "guardrails", which', 'ops'));
});

test('pinOf: the pin or an error, no silent comparison with undefined', () => {
	expect(pinOf({ node: '26.8.1' }, 'node')).toBe('26.8.1');
	expect(() => pinOf({}, 'node')).toThrow('canon has no node pin');
});
