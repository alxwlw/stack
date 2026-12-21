import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parseDocument } from 'yaml';

import type { Canon } from './canon.ts';
import { checkRepo, plan, syncRepo } from './check.ts';
import { LOCKFILE, WORKSPACE_FILE } from './repo.ts';
import { repoDir, testCanon, testRepo } from './testkit.ts';
import { rulesOnly, TEST_SETTINGS } from './testkit-sources.ts';

// pnpm сверяет старый лок с возрастом раньше, чем обновляет его: пока прошлому релизу канона меньше суток, запись
// без его версии роняет `pnpm install` того же прохода.

const canonOf = (version: string): Canon =>
	testCanon({
		settings: { ...TEST_SETTINGS, rules: rulesOnly('release-age', 'release-age-exclude') },
		catalogs: { dev: { '@test/stack': version, '@test/other': '2.0.0' } },
	});
const canon = canonOf('1.10.0');

const ws = (extra: string): string =>
	`packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    '@test/stack': 1.10.0\n    '@test/other': 2.0.0\n${extra}`;
const AGE = 'minimumReleaseAge: 1440\n';
const EXCLUDE = 'minimumReleaseAgeExclude';

// Вид настоящего лока pnpm 12: первый документ — сам pnpm, второй — пакеты; в snapshots к версии дописаны peers.
const lock = (...keys: string[]): string =>
	[
		"---\nlockfileVersion: '9.0'\n\npackages:\n\n  'pnpm@12.0.0':\n    hasBin: true\n",
		"---\nlockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    devDependencies:\n      '@test/stack':\n        specifier: catalog:dev\n        version: 7.7.7\n",
		'packages:\n',
		...keys.map((k) => `  ${k}:\n    resolution: {integrity: sha512-x}\n`),
		'snapshots:\n',
		...keys.map((k) => `  ${k.replace(/'$/, "(peer@8.8.8)'")}: {}\n`),
	].join('\n');

const entries = (text: string, locked: string | undefined, c: Canon = canon): string[] =>
	plan(
		testRepo(c, {
			[WORKSPACE_FILE]: text,
			...(locked === undefined ? {} : { [LOCKFILE]: locked }),
		}),
		c,
	).flatMap((d) =>
		d.code === 'release-age-exclude' && d.change !== undefined && 'value' in d.change
			? [String(d.change.value)]
			: [],
	);

test('версия из лока остаётся в записи рядом с новой', () => {
	const text = ws(`${AGE}${EXCLUDE}:\n  - '@test/stack@1.9.0'\n  - '@test/other@2.0.0'\n`);
	expect(entries(text, lock("'@test/stack@1.9.0'"))).toStrictEqual(['@test/stack@1.9.0 || 1.10.0']);
});

test('записи не было: новая несёт и версию из лока', () => {
	expect(entries(ws(''), lock("'@test/other@1.0.0'", "'@test/stack@1.9.0'"))).toStrictEqual([
		'@test/stack@1.9.0 || 1.10.0',
		'@test/other@1.0.0 || 2.0.0',
	]);
});

test('версии прежней записи, которых в локе нет, уходят', () => {
	const text = ws(`${AGE}${EXCLUDE}:\n  - '@test/stack@1.7.0 || 1.8.0 || 1.9.0'\n`);
	expect(entries(text, lock("'@test/stack@1.9.0'"))[0]).toBe('@test/stack@1.9.0 || 1.10.0');
});

test('в локе две версии пакета — в записи обе, каждая один раз', () => {
	expect(entries(ws(AGE), lock("'@test/stack@1.6.0'", "'@test/stack@1.9.0'"))[0]).toBe(
		'@test/stack@1.6.0 || 1.9.0 || 1.10.0',
	);
});

test('в локе уже версия канона — она одна', () => {
	expect(entries(ws(AGE), lock("'@test/stack@1.10.0'"))[0]).toBe('@test/stack@1.10.0');
});

test.each([
	['лока нет', undefined],
	['лок пуст', ''],
	['в локе другой пакет с тем же началом имени', lock("'@test/stack-extra@1.9.0'")],
	['пакет в локе не из реестра', lock("'@test/stack@file:../stack'")],
])('%s — в записи одна версия канона', (_name, locked) => {
	expect(entries(ws(AGE), locked)[0]).toBe('@test/stack@1.10.0');
});

test('имя без scope в локе стоит без кавычек, точка в имени — не «любой знак»', () => {
	const c = testCanon({
		settings: {
			...TEST_SETTINGS,
			ownPackages: ['acme.kit'],
			rules: rulesOnly('release-age', 'release-age-exclude'),
		},
		catalogs: { dev: { 'acme.kit': '2.0.0' } },
	});
	const text = `packages: []\ncatalogs:\n  dev:\n    acme.kit: 2.0.0\n${AGE}`;
	expect(entries(text, lock('acme.kit@1.0.0', 'acmeXkit@1.5.0'), c)).toStrictEqual([
		'acme.kit@1.0.0 || 2.0.0',
	]);
});

test('sync на диске: повтор пуст, следующий релиз снова оставляет две версии', () => {
	const dir = repoDir({
		[WORKSPACE_FILE]: ws(`${AGE}${EXCLUDE}:\n  - '@test/stack@1.9.0'\n  - '@test/other@2.0.0'\n`),
		[LOCKFILE]: lock("'@test/stack@1.9.0'"),
	});
	const own = (): unknown =>
		parseDocument(readFileSync(join(dir, WORKSPACE_FILE), 'utf8')).toJS()[EXCLUDE][0];
	syncRepo(dir, canon, []);
	expect(own()).toBe('@test/stack@1.9.0 || 1.10.0');
	expect(checkRepo(dir, canon, []).findings).toStrictEqual([]);
	expect(syncRepo(dir, canon, []).applied).toStrictEqual([]);

	const next = repoDir({
		[WORKSPACE_FILE]: readFileSync(join(dir, WORKSPACE_FILE), 'utf8'),
		[LOCKFILE]: lock("'@test/stack@1.10.0'"),
	});
	syncRepo(next, canonOf('1.11.0'), []);
	expect(parseDocument(readFileSync(join(next, WORKSPACE_FILE), 'utf8')).toJS()[EXCLUDE][0]).toBe(
		'@test/stack@1.10.0 || 1.11.0',
	);
});
