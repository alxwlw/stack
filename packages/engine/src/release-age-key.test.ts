import { expect, test } from 'bun:test';

import { renderChanges } from './apply.ts';
import type { Canon } from './canon.ts';
import { check, plan } from './check.ts';
import { type Exception, isHeld, resolve } from './exceptions.ts';
import { WORKSPACE_FILE } from './repo.ts';
import { testCanon, testRepo } from './testkit.ts';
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

// sync на значениях: план → удержание → итоговый текст файла; диск не участвует.
function rendered(text: string, c: Canon = CANON, exceptions: Exception[] = []): string {
	const repo = testRepo(c, { [WORKSPACE_FILE]: text });
	const applied = resolve(plan(repo, c, exceptions), exceptions).findings.filter((d) => !isHeld(d));
	return (
		renderChanges(
			repo.files,
			applied.map((d) => d.change),
		).get(WORKSPACE_FILE) ?? text
	);
}

test('ключа нет — одна находка с правкой, sync дописывает число последней строкой', () => {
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
		'пустое с комментарием',
		`minimumReleaseAge: # why\n${BASE}`,
		`minimumReleaseAge: 1440 # why\n${BASE}`,
	],
	['~', `minimumReleaseAge: ~\n${BASE}`, `minimumReleaseAge: 1440\n${BASE}`],
	[
		'хвостовой комментарий файла',
		`${BASE}\n# tail\n`,
		`${BASE}minimumReleaseAge: 1440\n\n# tail\n`,
	],
	['пустой файл', '', 'minimumReleaseAge: 1440\n'],
])('не задан (%s) — ключ на месте, остальное прежнее', (_, before, after) => {
	expect(rendered(before)).toBe(after);
});

test.each(['1440', "'1440'", '0x5A0', '10080'])('minimumReleaseAge: %s — находок нет', (value) => {
	expect(findings(`${BASE}minimumReleaseAge: ${value}\n`)).toStrictEqual([]);
});

test('ссылка на якорь: значение 1440 — находок нет, 60 — находка «меньше»', () => {
	expect(findings(`age: &age 1440\nminimumReleaseAge: *age\n${BASE}`)).toStrictEqual([]);
	const low = findings(`age: &age 60\nminimumReleaseAge: *age\n${BASE}`);
	expect(low.map((f) => f.message)).toStrictEqual([
		"minimumReleaseAge is 60, below the canon's 1440 minutes: raise it by hand",
	]);
});

test.each(['0', '60', '1439'])(
	'minimumReleaseAge: %s — одна находка без правки, файл прежний',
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
	'minimumReleaseAge: %s — не число минут: одна находка без правки, файл прежний',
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

test('параметр действует: канон с 2880 — 1440 мало, пустой файл получает 2880', () => {
	const c = canonOf(2880);
	expect(findings(`${BASE}minimumReleaseAge: 1440\n`, c).map((f) => f.message)).toStrictEqual([
		"minimumReleaseAge is 1440, below the canon's 2880 minutes: raise it by hand",
	]);
	expect(rendered(BASE, c)).toBe(`${BASE}minimumReleaseAge: 2880\n`);
});

test('нет pnpm-workspace.yaml — находок нет', () => {
	const repo = testRepo(CANON, { [WORKSPACE_FILE]: null });
	expect(check(repo, CANON, [])).toStrictEqual([]);
});

test('верх файла — список: находок нет, sync файл не трогает', () => {
	expect(findings('- a\n')).toStrictEqual([]);
	expect(rendered('- a\n')).toBe('- a\n');
});

const WHOLE_FILE: Exception = { file: WORKSPACE_FILE, rule: 'release-age', reason: 'r' };
const ANY_RULE: Exception = { file: WORKSPACE_FILE, reason: 'r' };

test.each([WHOLE_FILE, ANY_RULE])(
	'исключение %j держит находку «меньше» и не протухает',
	(exception) => {
		const found = findings(`${BASE}minimumReleaseAge: 0\n`, CANON, [exception]);
		expect(found.map((f) => [f.code, f.suppressedBy])).toStrictEqual([['release-age', exception]]);
	},
);

test.each([WHOLE_FILE, ANY_RULE])('исключение %j на 1440 протухло', (exception) => {
	const found = findings(`${BASE}minimumReleaseAge: 1440\n`, CANON, [exception]);
	expect(found.map((f) => f.code)).toStrictEqual(['stale-exception']);
});

test('исключение на файл без rule держит только release-age, а не release-age-exclude и catalog-drift', () => {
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
