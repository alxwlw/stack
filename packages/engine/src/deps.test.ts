import { expect, test } from 'bun:test';

import { check } from './check.ts';
import type { FindingCode } from './findings.ts';
import { testCanon, testRepo } from './testkit.ts';
import { ACME_WITH_PRESET, TEST_RENOVATE_PRESET } from './testkit-sources.ts';

// The testCanon node pin deliberately differs from the real canon (26.x): otherwise the engines-node
// test cannot tell canon.pins.node from a hardcoded constant.
const canon = testCanon({ catalogs: { dev: { oxlint: '1.83.0' }, libs: { react: '19.2.7' } } });

// Findings with the given codes in a repository that agrees with the canon, with the test's edits (null deletes a file).
const found = (over: Record<string, string | null>, ...codes: FindingCode[]) =>
	check(testRepo(canon, over), canon, []).filter((f) => codes.includes(f.code));

// The test's Renovate config instead of the fixture's seeded one: the repository has one config.
const renovate = (over: Record<string, string>) =>
	found({ 'renovate.json5': null, ...over }, 'renovate-preset', 'unreadable-file');

test('a canon package declared by a version instead of catalog: is a finding', () => {
	// Names come from every canon group (dev and libs); lodash is not in the canon.
	expect(
		found(
			{
				'packages/a/package.json':
					'{ "name": "a", "dependencies": { "react": "18.3.1" }, "devDependencies": { "oxlint": "1.70.0", "lodash": "4.17.21" } }',
			},
			'inline-version',
		),
	).toMatchObject([
		{ code: 'inline-version', target: 'packages/a/package.json:react', name: 'react' },
		{ code: 'inline-version', target: 'packages/a/package.json:oxlint', name: 'oxlint' },
	]);
});

test('inline-version: the text names the canon group, and both for a package in two groups', () => {
	const c = testCanon({
		catalogs: { dev: { vite: '8.1.0' }, libs: { react: '19.2.7', vite: '8.1.0' } },
	});
	const repo = testRepo(c, {
		'packages/a/package.json': '{ "dependencies": { "react": "^19.0.0", "vite": "8.0.0" } }',
	});
	expect(check(repo, c, []).map((f) => f.message)).toStrictEqual([
		'react is declared as "^19.0.0" instead of "catalog:libs"',
		'vite is declared as "8.0.0" instead of "catalog:dev" or "catalog:libs"',
	]);
});

test('a non-string dependency version is neither a crash nor a finding (DP-036)', () => {
	expect(() =>
		found({ 'package.json': '{"devDependencies":{"oxlint":5,"react":null}}' }, 'inline-version'),
	).not.toThrow();
	expect(
		found({ 'package.json': '{"devDependencies":{"oxlint":5,"react":null}}' }, 'inline-version'),
	).toEqual([]);
});

test('catalog: is not a violation', () => {
	expect(
		found(
			{
				'packages/a/package.json':
					'{ "name": "a", "devDependencies": { "oxlint": "catalog:dev" } }',
			},
			'inline-version',
		),
	).toEqual([]);
});

test('workspace: is not a violation either', () => {
	expect(
		found(
			{
				'packages/a/package.json':
					'{ "name": "a", "devDependencies": { "oxlint": "workspace:*" } }',
			},
			'inline-version',
		),
	).toEqual([]);
});

test('engines.node that does not cover the pin is a finding', () => {
	const engines = (json: string) => found({ 'package.json': json }, 'engines-node');
	expect(
		engines('{ "name": "r", "packageManager": "pnpm@10.99.0", "engines": { "node": "^24" } }').map(
			(f) => [f.code, f.message],
		),
	).toEqual([
		[
			'engines-node',
			'"^24" doesn\'t cover the canon pin 25.4.1 — proto will rewrite .prototools from engines',
		],
	]);
	// ^25 covers the fixture pin but not the real 26.x: a constant instead of canon.pins.node fails the test.
	expect(engines('{ "name": "r", "engines": { "node": "^25" } }')).toEqual([]);
	expect(engines('{ "name": "r" }')).toEqual([]);
});

test('a non-string engines.node (a number) is a finding, as on base: compared as is', () => {
	expect(
		found({ 'package.json': '{ "name": "r", "engines": { "node": 20 } }' }, 'engines-node').map(
			(f) => [f.code, f.message],
		),
	).toEqual([
		[
			'engines-node',
			'"20" doesn\'t cover the canon pin 25.4.1 — proto will rewrite .prototools from engines',
		],
	]);
});

// Package traversal order is not guaranteed: findings are looked up by code with .find, not by position.
test('a broken package.json is an unreadable-file finding, the other packages are still checked', () => {
	const result = found(
		{
			'packages/broken/package.json': '{ "name": "broken", ',
			'packages/a/package.json': '{ "name": "a", "devDependencies": { "oxlint": "1.70.0" } }',
		},
		'unreadable-file',
		'inline-version',
	);
	expect(result.find((f) => f.code === 'unreadable-file')?.target).toBe(
		'packages/broken/package.json',
	);
	expect(result.find((f) => f.code === 'inline-version')?.target).toBe(
		'packages/a/package.json:oxlint',
	);
});

test('a broken root package.json: engines-node is silent, one finding, with and without pnpm-workspace.yaml', () => {
	for (const ws of ['packages:\n  - packages/*\n', null]) {
		const result = found(
			{ 'package.json': '{ "name": "r", ', 'pnpm-workspace.yaml': ws },
			'engines-node',
			'unreadable-file',
			'inline-version',
		);
		expect(
			result.map((f) => [f.code, f.target]),
			`workspace: ${ws !== null}`,
		).toEqual([['unreadable-file', 'package.json']]);
	}
});

test('without pnpm-workspace.yaml the catalog rules are silent', () => {
	expect(
		found(
			{
				'pnpm-workspace.yaml': null,
				'package.json': '{ "name": "ops", "devDependencies": { "oxlint": "1.70.0" } }',
			},
			'inline-version',
		),
	).toEqual([]);
});

// renovate-preset: the config is searched in Renovate's own order (the first found is the config),
// extends must hold the canon preset exactly with the #v1 tag.
const WITH_PRESET = `{
	// the consumer's own rules
	extends: ['config:recommended', '${TEST_RENOVATE_PRESET}'],
	packageRules: [{ groupName: 'types', matchPackageNames: ['@types/**'] }],
}

`;

test('renovate-preset: renovate.json5 with the preset has no finding', () => {
	expect(renovate({ 'renovate.json5': WITH_PRESET })).toEqual([]);
});

test('renovate-preset: .github/renovate.json with the preset has no finding', () => {
	expect(
		renovate({
			'.github/renovate.json': `{ "extends": ["config:recommended", "${TEST_RENOVATE_PRESET}"] }\n`,
		}),
	).toEqual([]);
});

// Profile ops: no pnpm-workspace.yaml, but the preset is still needed, it turns proto off.
test('renovate-preset: works without pnpm-workspace.yaml too', () => {
	const result = found(
		{
			'pnpm-workspace.yaml': null,
			'renovate.json5': null,
			'renovate.json': '{ "extends": ["config:recommended"] }\n',
		},
		'renovate-preset',
	);
	expect(result).toMatchObject([{ code: 'renovate-preset', target: 'renovate.json' }]);
});

test('renovate-preset: a preset without a tag, with #main or with a foreign major is a finding', () => {
	for (const ref of [
		'github>test/stack//renovate/canon.json5',
		'github>test/stack//renovate/canon.json5#main',
		'github>test/stack//renovate/canon.json5#v0',
	]) {
		const [f] = renovate({ 'renovate.json5': `{ extends: ['${ref}'] }\n` });
		expect(f?.code).toBe('renovate-preset');
		expect(f?.message).toContain(TEST_RENOVATE_PRESET);
	}
});

test('renovate-preset: the first config in search order decides, even if another has the preset', () => {
	expect(
		renovate({
			'renovate.json': '{ "extends": ["config:recommended"] }\n',
			'renovate.json5': WITH_PRESET,
		}).map((f) => [f.code, f.target]),
	).toEqual([['renovate-preset', 'renovate.json']]);
});

// extends absent or not an array is typical input when migrating from Dependabot: a finding, not a TypeError.
test('renovate-preset: a config without extends is a finding, not an exception', () => {
	for (const body of ['{ "packageRules": [] }\n', '{}\n']) {
		expect(() => renovate({ 'renovate.json': body })).not.toThrow();
		const result = renovate({ 'renovate.json': body });
		expect(result).toHaveLength(1);
		expect(result[0]?.code).toBe('renovate-preset');
		expect(result[0]?.target).toBe('renovate.json');
	}
});

test('renovate-preset: extends as a string, even one equal to the preset, is a finding', () => {
	const result = renovate({ 'renovate.json': `{ "extends": "${TEST_RENOVATE_PRESET}" }\n` });
	expect(result).toHaveLength(1);
	expect(result[0]?.code).toBe('renovate-preset');
	expect(result[0]?.target).toBe('renovate.json');
});

test('renovate-preset: no config is a finding with a stack sync hint', () => {
	const [f] = renovate({});
	expect(f?.code).toBe('renovate-preset');
	expect(f?.target).toBe('renovate.json5');
	expect(f?.message).toContain('stack sync');
});

test('renovate-preset: broken JSON5 is one unreadable-file, the preset is silent', () => {
	expect(renovate({ 'renovate.json5': '{ extends: [ \n' }).map((f) => [f.code, f.target])).toEqual([
		['unreadable-file', 'renovate.json5'],
	]);
});

test('dependabot-config: .yml and .yaml give a finding per file, silent without files', () => {
	const cfg = 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n';
	expect(found({}, 'dependabot-config')).toEqual([]);
	expect(
		found(
			{ '.github/dependabot.yml': cfg, '.github/dependabot.yaml': cfg },
			'dependabot-config',
		).map((f) => [f.code, f.target]),
	).toEqual([
		['dependabot-config', '.github/dependabot.yml'],
		['dependabot-config', '.github/dependabot.yaml'],
	]);
});

test('renovate-preset: the command name in messages comes from the canon settings', () => {
	const acme = testCanon({ settings: ACME_WITH_PRESET });
	const none = check(testRepo(acme, { 'renovate.json5': null }), acme, []).find(
		(f) => f.code === 'renovate-preset',
	);
	expect(none?.message).toContain('acme sync seeds renovate.json5');
	const bare = check(
		testRepo(acme, { 'renovate.json5': '{ extends: ["config:recommended"] }\n' }),
		acme,
		[],
	).find((f) => f.code === 'renovate-preset');
	expect(bare?.message).toEndWith('the bot fights acme sync');
});

// The preset address is a rule parameter: a foreign canon has its own, and the owner's preset does not fit it.
test("renovate-preset: the preset comes from the canon rule's parameter, not from a constant", () => {
	const ACME_PRESET = 'github>acme/canon//renovate/canon.json5#v3';
	const acme = testCanon({ settings: ACME_WITH_PRESET });
	const presets = (renovateText: string | null) =>
		check(testRepo(acme, { 'renovate.json5': renovateText }), acme, []).filter(
			(f) => f.code === 'renovate-preset',
		);
	expect(presets(null)[0]?.message).toContain(`"${ACME_PRESET}"`);
	expect(presets(`{ extends: ['${ACME_PRESET}'] }\n`)).toStrictEqual([]);
	const owner = presets(`{ extends: ['${TEST_RENOVATE_PRESET}'] }\n`);
	expect(owner).toHaveLength(1);
	expect(owner[0]?.message).toContain(`"${ACME_PRESET}"`);
});

const FORMER = 'github>acme/old//renovate/canon.json5#v1';
const FORMER_NIGHT = 'github>acme/old//renovate/night.json5#v1';
const movedCanon = testCanon({
	settings: {
		...ACME_WITH_PRESET,
		rules: {
			...ACME_WITH_PRESET.rules,
			'renovate-preset': {
				preset: 'github>acme/canon//renovate/canon.json5#v3',
				moved: {
					[FORMER]: 'github>acme/canon//renovate/canon.json5#v3',
					[FORMER_NIGHT]: 'github>acme/canon//renovate/night.json5#v3',
				},
			},
		},
	},
});
const movedFindings = (renovateText: string) =>
	check(testRepo(movedCanon, { 'renovate.json5': renovateText }), movedCanon, [])
		.filter((f) => f.code === 'renovate-preset')
		.map((f) => ({
			target: f.target,
			message: f.message,
			fix: 'fix' in f ? f.fix : undefined,
		}));

test('renovate-preset: former addresses give one finding per file with a fix, without "must include"', () => {
	const night = 'github>acme/canon//renovate/night.json5#v3';
	const preset = 'github>acme/canon//renovate/canon.json5#v3';
	// An address is repeated: the finding text names it once.
	expect(
		movedFindings(`{ extends: ['${FORMER}', '${FORMER_NIGHT}'], ignorePresets: ['${FORMER}'] }\n`),
	).toStrictEqual([
		{
			target: 'renovate.json5',
			message: `former address of a canon preset: "${FORMER}" → "${preset}", "${FORMER_NIGHT}" → "${night}" — the files at the former address only forward`,
			fix: `renovate.json5: ${FORMER} → ${preset}, ${FORMER_NIGHT} → ${night}`,
		},
	]);
});

test('renovate-preset: only another former address is replaced, "must include" stays beside it', () => {
	const found = movedFindings(`{ extends: ['${FORMER_NIGHT}'] }\n`);
	expect(found.map((f) => [f.message.split(':')[0], f.fix === undefined])).toStrictEqual([
		['former address of a canon preset', false],
		[
			'"extends" must include "github>acme/canon//renovate/canon.json5#v3" — without the canon preset the bot fights acme sync',
			true,
		],
	]);
});

// The parsed value equals the former address, but the text writes it escaped: sync will not replace it.
test('renovate-preset: a former address with escapes does not count as the new one', () => {
	const escaped = FORMER.replace('/', '\\/');
	const found = movedFindings(`{ extends: ["${escaped}"] }\n`);
	expect(found).toHaveLength(1);
	expect(found[0]?.message).toStartWith('"extends" must include');
	expect(found[0]?.fix).toBeUndefined();
});
