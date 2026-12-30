import { expect, test } from 'bun:test';

import type { Canon } from './canon.ts';
import { checkRepo, RULE_MODULES, syncRepo } from './check.ts';
import type { RuleTable } from './rule.ts';
import { RULE_NAMES, type RuleName, type RuleSettings } from './rule-settings.ts';
import { catalogRefsFiles, repoDir, testCanon } from './testkit.ts';
import { rulesOnly, rulesWithout, TEST_RENOVATE_PRESET, TEST_SETTINGS } from './testkit-sources.ts';

interface Sample {
	/** Repository files on which the rule reports a finding. */
	files: Record<string, string>;
	/** Canon fields beyond testCanon() without which the rule stays silent (catalogs, own packages). */
	canon?: Partial<Omit<Canon, 'settings'>>;
	/** Parameters of the enabled rule beyond TEST_RULES: what the owner's canon does not have. */
	params?: RuleSettings;
}

const WORKSPACE_DEV = (catalog: string) =>
	`packages:\n  - packages/*\n\ncatalogs:\n  dev:\n${catalog}`;

const FORMER_PRESET = 'github>test/old//renovate/canon.json5#v1';

// Record<RuleName, …>: a rule name without a sample does not compile.
const SAMPLES: Record<RuleName, Sample> = {
	'release-age': { files: { 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n' } },
	'release-age-exclude': {
		files: {
			'pnpm-workspace.yaml': `${WORKSPACE_DEV("    '@test/stack': 1.10.0\n")}minimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - foo@1.0.0\n`,
		},
		canon: { catalogs: { dev: { '@test/stack': '1.10.0' } } },
	},
	'package-manager': {
		files: { 'package.json': '{ "name": "r", "packageManager": "pnpm@11.1.2" }\n' },
	},
	'inline-version': {
		files: {
			'pnpm-workspace.yaml': WORKSPACE_DEV('    oxlint: 1.83.0\n'),
			'packages/a/package.json': '{ "name": "a", "devDependencies": { "oxlint": "1.70.0" } }',
		},
		canon: { catalogs: { dev: { oxlint: '1.83.0' } } },
	},
	'catalog-source': {
		files: {
			'pnpm-workspace.yaml': `${WORKSPACE_DEV('    oxlint: 1.83.0\n')}catalog:\n  oxlint: 1.80.0\n`,
			'packages/a/package.json': '{ "name": "a", "devDependencies": { "oxlint": "catalog:" } }',
		},
		canon: { catalogs: { dev: { oxlint: '1.83.0' } } },
	},
	'engines-node': { files: { 'package.json': '{ "engines": { "node": "^24" } }' } },
	'renovate-preset': {
		files: { 'renovate.json5': `{ extends: ['${FORMER_PRESET}'] }\n` },
		params: {
			'renovate-preset': {
				preset: TEST_RENOVATE_PRESET,
				moved: { [FORMER_PRESET]: TEST_RENOVATE_PRESET },
			},
		},
	},
	'dependabot-config': { files: { '.github/dependabot.yml': 'version: 2\n' } },
	'canon-not-extended': {
		files: { '.oxlintrc.json': '{}' },
		canon: { files: [{ dest: '.oxlintrc.json', content: '{}', strategy: 'create-if-absent' }] },
	},
	'moon-toolchain-version': {
		files: { '.moon/toolchains.yml': "pnpm:\n  version: '9.0.0'\nnode: {}\n" },
	},
	'moon-v1-toolchain': { files: { '.moon/toolchain.yml': 'node: {}\n' } },
	'moon-default-branch': {
		files: { '.moon/workspace.yml': "projects:\n  app: 'apps/app'\n" },
	},
	'toolchain-pin': {
		files: { 'apps/api/Dockerfile': 'FROM node:26.11.1-alpine AS base\n' },
		canon: { pins: { node: '26.13.1', pnpm: '12.21.0' } },
	},
	'action-input-pin': {
		files: {
			'.github/workflows/ci.yml':
				'jobs:\n  a:\n    steps:\n      - uses: foundry-rs/foundry-toolchain@v1\n        with:\n          version: v1.10.0\n',
		},
	},
};

function run(name: RuleName, rules: RuleSettings) {
	const s = SAMPLES[name];
	const own = name in rules ? s.params : undefined;
	const settings = { ...TEST_SETTINGS, rules: { ...rules, ...own } };
	const canon = testCanon({ ...s.canon, settings });
	return { dir: repoDir({ ...catalogRefsFiles(canon), ...s.files }), canon };
}

test.each(RULE_NAMES)(
	'%s: enabled alone, it reports findings, all with the code of the rule',
	(name) => {
		const { dir, canon } = run(name, rulesOnly(name));
		const codes = checkRepo(dir, canon, []).findings.map((f) => f.code);
		expect(codes.length).toBeGreaterThan(0);
		expect(codes.filter((c) => c !== name)).toStrictEqual([]);
	},
);

test.each(RULE_NAMES)('%s: disabled, no finding carries its code', (name) => {
	const { dir, canon } = run(name, rulesWithout(name));
	expect(checkRepo(dir, canon, []).findings.map((f) => f.code)).not.toContain(name);
});

// `satisfies` keeps the entries' own types: an entry without a plan has no `plan` key, hence `in`.
const PLANNED = RULE_NAMES.filter((n) => 'plan' in RULE_MODULES[n]);

test('the rules with a plan are release-age, release-age-exclude, package-manager, catalog-source, renovate-preset, moon-default-branch, toolchain-pin, action-input-pin', () => {
	expect(PLANNED).toStrictEqual([
		'release-age',
		'release-age-exclude',
		'package-manager',
		'catalog-source',
		'renovate-preset',
		'moon-default-branch',
		'toolchain-pin',
		'action-input-pin',
	]);
});

test.each(PLANNED)('%s: disabled, sync does not apply its edit; enabled, it does', (name) => {
	const off = run(name, rulesWithout(name));
	expect(syncRepo(off.dir, off.canon, []).applied.map((d) => d.code)).not.toContain(name);
	const on = run(name, rulesOnly(name));
	expect(syncRepo(on.dir, on.canon, []).applied.map((d) => d.code)).toContain(name);
});

// The test is empty: its "assertion" is that the file passes `tsc --build`.
test('a rule name without a sample and without a table entry does not compile', () => {
	const { 'toolchain-pin': _sample, ...rest } = SAMPLES;
	// @ts-expect-error — the samples have no toolchain-pin
	const samples: Record<RuleName, Sample> = rest;
	const { 'toolchain-pin': _module, ...restModules } = RULE_MODULES;
	// @ts-expect-error — the table has no toolchain-pin
	const modules: RuleTable = restModules;
	expect([Object.keys(samples).length, Object.keys(modules).length]).toStrictEqual([13, 13]);
});
