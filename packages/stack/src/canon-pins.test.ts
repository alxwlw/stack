import { expect, test } from 'bun:test';

import { canonFor, pinOf, readCanonSource } from './canon.ts';
import type { CanonSettings } from './canon-settings.ts';
import type { StackConfig } from './config.ts';
import { GROUP_PINS, RULE_PINS } from './rule-settings.ts';
import { repoDir } from './testkit.ts';
import { OWNER_SOURCE } from './testkit-owner.ts';
import { pinFree, rulesWithout, TEST_PACKAGE_JSON, TEST_SETTINGS } from './testkit-sources.ts';

interface Prototools {
	appliesTo: string[];
	group?: string;
	content: string;
}

// canon/ на диске: настройки и записи .prototools (файл files/p<i>), без других файлов.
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
const ALL = ['node', 'contracts', 'infra'];
const BOTH = 'node = "26.8.1"\npnpm = "11.15.0"\n';
const cfg = (profile: StackConfig['profile'] = 'node'): StackConfig => ({
	profile,
	with: [],
	exceptions: [],
});
const NEEDS = (key: string, p: string) =>
	`canon settings: ${key} needs the pins of the canon's .prototools, and no manifest entry outside a group writes .prototools for profile "${p}"`;

test('RULE_PINS и GROUP_PINS: что правилу и группе нужно от .prototools', () => {
	expect(RULE_PINS).toStrictEqual({
		'release-age-exclude': null,
		'package-manager': ['pnpm'],
		'inline-version': null,
		'engines-node': ['node'],
		'renovate-preset': null,
		'dependabot-config': null,
		'canon-not-extended': null,
		'moon-toolchain-version': [],
		'moon-v1-toolchain': null,
		'moon-default-branch': null,
		'toolchain-pin': [],
	});
	expect(GROUP_PINS).toStrictEqual({ peers: null, 'repo-rules': null, guardrails: [] });
});

test('канон без .prototools и без правил с пинами — законный канон с пустыми пинами', () => {
	expect(canonFor(pinCanon(NO_PINS), cfg()).pins).toStrictEqual({});
});

test.each(['engines-node', 'package-manager', 'toolchain-pin', 'moon-toolchain-version'] as const)(
	'канон без .prototools включил %s — ошибка пакета канона с ключом правила',
	(name) => {
		expect(() => pinCanon({ ...NO_PINS, rules: { ...NO_PINS.rules, [name]: {} } })).toThrow(
			NEEDS(`"rules.${name}"`, 'node'),
		);
	},
);

test('канон без .prototools предлагает guardrails — ошибка пакета канона с ключом groups', () => {
	expect(() => pinCanon({ ...NO_PINS, groups: ['guardrails'] })).toThrow(
		NEEDS('"groups" offers "guardrails", which', 'node'),
	);
});

test('.prototools есть не у каждого профиля или только в группе — ошибка называет профиль', () => {
	const toolchain = { ...NO_PINS, rules: { ...NO_PINS.rules, 'toolchain-pin': {} } };
	expect(() => pinCanon(toolchain, [{ appliesTo: ['node'], content: BOTH }])).toThrow(
		NEEDS('"rules.toolchain-pin"', 'contracts'),
	);
	expect(() => pinCanon(toolchain, [{ appliesTo: ALL, group: 'g', content: BOTH }])).toThrow(
		NEEDS('"rules.toolchain-pin"', 'node'),
	);
	expect(
		canonFor(pinCanon(toolchain, [{ appliesTo: ALL, content: BOTH }]), cfg('infra')).pins,
	).toStrictEqual({
		node: '26.8.1',
		pnpm: '11.15.0',
	});
});

test('engines-node без пина node, package-manager без пина pnpm — ошибка с именем пина', () => {
	const on = (name: 'engines-node' | 'package-manager') => ({
		...NO_PINS,
		rules: { ...NO_PINS.rules, [name]: {} },
	});
	expect(() =>
		pinCanon(on('engines-node'), [{ appliesTo: ALL, content: 'pnpm = "11.15.0"\n' }]),
	).toThrow(
		`canon settings: "rules.engines-node" needs the "node" pin, and the canon's .prototools for profile "node" has none`,
	);
	expect(() =>
		pinCanon(on('package-manager'), [{ appliesTo: ALL, content: 'node = "26.8.1"\n' }]),
	).toThrow(
		`canon settings: "rules.package-manager" needs the "pnpm" pin, and the canon's .prototools for profile "node" has none`,
	);
});

test('пин есть, но пуст — как отсутствующий: та же ошибка с именем пина', () => {
	const settings = { ...NO_PINS, rules: { ...NO_PINS.rules, 'engines-node': {} } };
	expect(() =>
		pinCanon(settings, [{ appliesTo: ALL, content: 'node = ""\npnpm = "11.15.0"\n' }]),
	).toThrow(
		`canon settings: "rules.engines-node" needs the "node" pin, and the canon's .prototools for profile "node" has none`,
	);
});

test('.prototools без node и pnpm законен, пока их не требует ни одно правило', () => {
	const moon = {
		...NO_PINS,
		rules: { ...NO_PINS.rules, 'toolchain-pin': {}, 'moon-toolchain-version': {} },
	};
	const source = pinCanon(moon, [{ appliesTo: ALL, content: 'bun = "1.3.0"\n' }]);
	expect(canonFor(source, cfg()).pins).toStrictEqual({ bun: '1.3.0' });
});

test('порядок проверки — RULE_NAMES, затем группы, профили — по настройкам, не по ключам', () => {
	const rules = { 'toolchain-pin': {}, ...NO_PINS.rules, 'engines-node': {} };
	expect(() => pinCanon({ ...NO_PINS, rules, groups: ['guardrails'] })).toThrow(
		NEEDS('"rules.engines-node"', 'node'),
	);
	const profiles: CanonSettings = {
		...NO_PINS,
		profiles: ['infra', 'node'],
		groups: ['guardrails'],
	};
	expect(() => pinCanon(profiles)).toThrow(NEEDS('"groups" offers "guardrails", which', 'infra'));
});

test('канон владельца включает engines-node и package-manager: node и pnpm у него есть в каждом профиле', () => {
	expect(Object.keys(OWNER_SOURCE.settings.rules)).toEqual(
		expect.arrayContaining(['engines-node', 'package-manager']),
	);
	for (const profile of OWNER_SOURCE.settings.profiles) {
		const { pins } = canonFor(OWNER_SOURCE, cfg(profile));
		expect(pins.node).toMatch(/^\d+\.\d+\.\d+$/);
		expect(pins.pnpm).toMatch(/^\d+\.\d+\.\d+$/);
	}
});

test('pinOf: пин или ошибка — молча сравнить с undefined нельзя', () => {
	expect(pinOf({ node: '26.8.1' }, 'node')).toBe('26.8.1');
	expect(() => pinOf({}, 'node')).toThrow('canon has no node pin');
});
