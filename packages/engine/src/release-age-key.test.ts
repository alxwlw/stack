import { expect, test } from 'bun:test';

import type { Canon } from './canon.ts';
import { check } from './check.ts';
import type { Exception } from './exceptions.ts';
import { WORKSPACE_FILE } from './repo.ts';
import { testCanon, testRepo } from './testkit.ts';
import { renderedWorkspace } from './testkit-render.ts';
import { rulesOnly, TEST_SETTINGS } from './testkit-sources.ts';

const BASE = 'packages:\n  - packages/*\n';

const canonOf = (minutes = 1440, names: Parameters<typeof rulesOnly> = ['release-age']): Canon =>
	testCanon({
		settings: {
			...TEST_SETTINGS,
			rules: { ...rulesOnly(...names), 'release-age': { minutes } },
		},
	});

const CANON = canonOf();

const findings = (text: string, c: Canon = CANON, exceptions: Exception[] = []) =>
	check(testRepo(c, { [WORKSPACE_FILE]: text }), c, exceptions);

const rendered = (text: string, c: Canon = CANON, exceptions: Exception[] = []): string =>
	renderedWorkspace(text, c, exceptions);

test('without the key there is one finding with a change, sync appends the number as the last line', () => {
	const found: unknown = findings(BASE);
	expect(found).toStrictEqual([
		{
			code: 'release-age',
			target: 'pnpm-workspace.yaml:minimumReleaseAge',
			file: 'pnpm-workspace.yaml',
			message: 'minimumReleaseAge is not set, the canon requires at least 1440 minutes',
			fix: 'pnpm-workspace.yaml minimumReleaseAge: — → 1440',
			change: {
				file: 'pnpm-workspace.yaml',
				kind: 'yaml-set',
				path: ['minimumReleaseAge'],
				value: 1440,
			},
		},
	]);
	expect(rendered(BASE)).toBe(`${BASE}minimumReleaseAge: 1440\n`);
	expect(findings(rendered(BASE))).toStrictEqual([]);
});

test.each([
	[
		'empty with a comment',
		`minimumReleaseAge: # why\n${BASE}`,
		`minimumReleaseAge: 1440 # why\n${BASE}`,
	],
	['~', `minimumReleaseAge: ~\n${BASE}`, `minimumReleaseAge: 1440\n${BASE}`],
	[
		'a trailing comment of the file',
		`${BASE}\n# tail\n`,
		`${BASE}minimumReleaseAge: 1440\n\n# tail\n`,
	],
	['an empty file', '', 'minimumReleaseAge: 1440\n'],
])('not set (%s): the key is in place, the rest is unchanged', (_, before, after) => {
	expect(rendered(before)).toBe(after);
});

test.each(['1440', "'1440'", '0x5A0', '10080'])(
	'minimumReleaseAge: %s gives no findings',
	(value) => {
		expect(findings(`${BASE}minimumReleaseAge: ${value}\n`)).toStrictEqual([]);
	},
);

test('an anchor reference: the value 1440 gives no findings, 60 gives the "smaller" finding', () => {
	expect(findings(`age: &age 1440\nminimumReleaseAge: *age\n${BASE}`)).toStrictEqual([]);
	const low = findings(`age: &age 60\nminimumReleaseAge: *age\n${BASE}`);
	expect(low.map((f) => f.message)).toStrictEqual([
		"minimumReleaseAge is 60, below the canon's 1440 minutes: raise it by hand",
	]);
});

test.each(['0', '60', '1439'])(
	'minimumReleaseAge: %s gives one finding without a change, the file is unchanged',
	(value) => {
		const text = `${BASE}minimumReleaseAge: ${value}\n`;
		const found = findings(text);
		expect(found).toStrictEqual([
			{
				code: 'release-age',
				target: 'pnpm-workspace.yaml:minimumReleaseAge',
				file: 'pnpm-workspace.yaml',
				message: `minimumReleaseAge is ${value}, below the canon's 1440 minutes: raise it by hand`,
			},
		]);
		expect('fix' in (found[0] ?? {})).toBe(false);
		expect('change' in (found[0] ?? {})).toBe(false);
		expect(rendered(text)).toBe(text);
	},
);

test.each(['-5', '1440.5', 'abc', 'true', '[1440]', '.inf', "''", "'  '"])(
	'minimumReleaseAge: %s is not a number of minutes: one finding without a change, the file is unchanged',
	(value) => {
		const text = `${BASE}minimumReleaseAge: ${value}\n`;
		const found = findings(text);
		expect(found).toStrictEqual([
			{
				code: 'release-age',
				target: 'pnpm-workspace.yaml:minimumReleaseAge',
				file: 'pnpm-workspace.yaml',
				message:
					'minimumReleaseAge is not a whole number of minutes, the canon requires at least 1440: set it by hand',
			},
		]);
		expect(rendered(text)).toBe(text);
	},
);

test('the parameter takes effect: with a canon of 2880, 1440 is too small and a file without the key gets 2880', () => {
	const c = canonOf(2880);
	expect(findings(`${BASE}minimumReleaseAge: 1440\n`, c).map((f) => f.message)).toStrictEqual([
		"minimumReleaseAge is 1440, below the canon's 2880 minutes: raise it by hand",
	]);
	expect(rendered(BASE, c)).toBe(`${BASE}minimumReleaseAge: 2880\n`);
});

test('without pnpm-workspace.yaml there are no findings', () => {
	const repo = testRepo(CANON, { [WORKSPACE_FILE]: null });
	expect(check(repo, CANON, [])).toStrictEqual([]);
});

test('a list at the top of the file: no findings, sync leaves the file alone', () => {
	expect(findings('- a\n')).toStrictEqual([]);
	expect(rendered('- a\n')).toBe('- a\n');
});

const RULE_ONLY: Exception = { file: WORKSPACE_FILE, rule: 'release-age', reason: 'r' };
const ANY_RULE: Exception = { file: WORKSPACE_FILE, reason: 'r' };

test.each([RULE_ONLY, ANY_RULE])(
	'the exception %j holds the "smaller" finding and does not go stale',
	(exception) => {
		const found = findings(`${BASE}minimumReleaseAge: 0\n`, CANON, [exception]);
		expect(found.map((f) => [f.code, f.suppressedBy])).toStrictEqual([['release-age', exception]]);
	},
);

test.each([RULE_ONLY, ANY_RULE])('the exception %j on 1440 is stale', (exception) => {
	const found = findings(`${BASE}minimumReleaseAge: 1440\n`, CANON, [exception]);
	expect(found.map((f) => f.code)).toStrictEqual(['stale-exception']);
});

test('an exception on the file without rule holds only release-age, not release-age-exclude or catalog-drift', () => {
	const c = testCanon({
		catalogs: { dev: { '@test/stack': '1.10.0', oxlint: '1.90.0' } },
		settings: {
			...TEST_SETTINGS,
			rules: { ...rulesOnly('release-age', 'release-age-exclude') },
		},
	});
	const text = `${BASE}\ncatalogs:\n  dev:\n    '@test/stack': 1.10.0\n    oxlint: 1.80.0\nminimumReleaseAge: 60\n`;
	const found = check(testRepo(c, { [WORKSPACE_FILE]: text }), c, [ANY_RULE]);
	expect(found.map((f) => [f.code, f.suppressedBy !== undefined])).toStrictEqual([
		['catalog-drift', false],
		['release-age-exclude', false],
		['release-age', true],
	]);
});
