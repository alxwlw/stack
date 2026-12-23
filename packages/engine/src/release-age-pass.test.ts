import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import type { Canon } from './canon.ts';
import { check, checkRepo, syncRepo } from './check.ts';
import type { Exception } from './exceptions.ts';
import { WORKSPACE_FILE } from './repo.ts';
import { catalogRefsFiles, repoDir, testCanon, testRepo } from './testkit.ts';
import { renderedWorkspace } from './testkit-render.ts';
import { rulesOnly, TEST_SETTINGS } from './testkit-sources.ts';

const TEXT = `packages:\n  - packages/*\n\ncatalogs:\n  dev:\n    '@test/stack': 1.10.0\n    '@test/other': 2.0.0\n`;

const canonOf = (...names: Parameters<typeof rulesOnly>): Canon =>
	testCanon({
		settings: { ...TEST_SETTINGS, rules: rulesOnly(...names) },
		catalogs: { dev: { '@test/stack': '1.10.0', '@test/other': '2.0.0' } },
	});

const canon = canonOf('release-age', 'release-age-exclude');

const rendered = (text: string, c: Canon = canon, exceptions: Exception[] = []): string =>
	renderedWorkspace(text, c, exceptions);

const found = (text: string, c: Canon = canon, exceptions: Exception[] = []) =>
	check(testRepo(c, { [WORKSPACE_FILE]: text }), c, exceptions);

const codes = (text: string, c: Canon = canon, exceptions: Exception[] = []) =>
	found(text, c, exceptions).map((f) => f.code);

test('один sync пишет ключ и записи своих пакетов, повторный check чист', () => {
	const dir = repoDir({ 'pnpm-workspace.yaml': TEXT, ...catalogRefsFiles(canon) });
	expect(syncRepo(dir, canon, []).applied.map((d) => d.target)).toStrictEqual([
		'pnpm-workspace.yaml:minimumReleaseAge',
		'minimumReleaseAgeExclude.@test/stack',
		'minimumReleaseAgeExclude.@test/other',
	]);
	expect(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')).toBe(
		`${TEXT}minimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
	expect(checkRepo(dir, canon, []).findings).toStrictEqual([]);
	expect(syncRepo(dir, canon, []).applied).toStrictEqual([]);
});

test('список уже есть: чужое и комментарии на месте, своя запись приведена, ключ записан', () => {
	const text = `${TEXT}minimumReleaseAgeExclude:\n  - foo@1.0.0 # why\n  # note\n  - '@test/stack@1.8.0 || 1.9.2'\n`;
	expect(rendered(text)).toBe(
		`${TEXT}minimumReleaseAgeExclude:\n  - foo@1.0.0 # why\n  # note\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\nminimumReleaseAge: 1440\n`,
	);
});

test('ключ без значения: тот же один проход, комментарий на месте', () => {
	const text = `${TEXT}minimumReleaseAge: # why\n`;
	expect(rendered(text)).toBe(
		`${TEXT}minimumReleaseAge: 1440 # why\nminimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
});

test.each([
	['исключение на файл', { file: 'pnpm-workspace.yaml', reason: 'r' }],
	['то же с rule release-age', { file: 'pnpm-workspace.yaml', rule: 'release-age', reason: 'r' }],
] satisfies [string, Exception][])('release-age удержан (%s): текст прежний', (_n, e) => {
	expect(rendered(TEXT, canon, [e])).toBe(TEXT);
	const out = found(TEXT, canon, [e]);
	expect(out.map((f) => f.code)).toStrictEqual(['release-age']);
	expect(out[0]).toHaveProperty('suppressedBy', e);
});

test('исключение на тот же файл с rule file-drift ключ не держит', () => {
	const e: Exception = { file: 'pnpm-workspace.yaml', rule: 'file-drift', reason: 'r' };
	expect(rendered(TEXT, canon, [e])).toBe(
		`${TEXT}minimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
});

test('удержан один пакет: ключ и запись другого записаны, исключение не протухшее', () => {
	const e: Exception = { catalog: 'dev', name: '@test/stack', reason: 'r' };
	expect(rendered(TEXT, canon, [e])).toBe(
		`${TEXT}minimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - '@test/other@2.0.0'\n`,
	);
	expect(codes(TEXT, canon, [e])).not.toContain('stale-exception');
});

test.each(['0', 'abc'])('minimumReleaseAge: %s — записей нет, текст прежний', (v) => {
	const text = `${TEXT}minimumReleaseAge: ${v}\n`;
	expect(codes(text)).not.toContain('release-age-exclude');
	expect(rendered(text)).toBe(text);
});

test('minimumReleaseAge: 60 — записи планируются, ключ прежний', () => {
	const text = `${TEXT}minimumReleaseAge: 60\n`;
	expect(rendered(text)).toBe(
		`${text}minimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
});

test('release-age выключен: без ключа план пуст, с ключом записи как раньше', () => {
	const off = canonOf('release-age-exclude');
	expect(rendered(TEXT, off)).toBe(TEXT);
	expect(codes(TEXT, off)).toStrictEqual([]);
	const keyed = `${TEXT}minimumReleaseAge: 1440\n`;
	expect(rendered(keyed, off)).toBe(
		`${keyed}minimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
});

test('release-age-exclude выключен: записан только ключ', () => {
	expect(rendered(TEXT, canonOf('release-age'))).toBe(`${TEXT}minimumReleaseAge: 1440\n`);
});

test('release-age выключен: ссылка на якорь читается как заданный возраст, записи планируются', () => {
	const text = `${TEXT}age: &a 1440\nminimumReleaseAge: *a\n`;
	expect(rendered(text, canonOf('release-age-exclude'))).toBe(
		`${text}minimumReleaseAgeExclude:\n  - '@test/stack@1.10.0'\n  - '@test/other@2.0.0'\n`,
	);
});

test('канон с release-age: согласованный репозиторий чист', () => {
	const c = canonOf('release-age', 'release-age-exclude');
	expect(check(testRepo(c), c, [])).toStrictEqual([]);
});
