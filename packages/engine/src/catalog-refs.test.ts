import { expect, test } from 'bun:test';

import { catalogRef, catalogRefs, refsKnown } from './catalog-refs.ts';
import { ioError, testCanon, testRepo } from './testkit.ts';

const canon = testCanon();
const HEAD = 'packages:\n  - packages/*\n';
const refs = (files: Parameters<typeof testRepo>[1]) => catalogRefs(testRepo(canon, files));
const names = (files: Parameters<typeof testRepo>[1]) =>
	refs(files).map((r) => `${r.name} ← ${r.catalog}`);

test('ссылка в каждом из четырёх разделов вложенного package.json — со своим section', () => {
	const file = 'packages/a/package.json';
	const text = JSON.stringify({
		optionalDependencies: { d: 'catalog:four' },
		peerDependencies: { c: 'catalog:three' },
		devDependencies: { b: 'catalog:two' },
		dependencies: { a: 'catalog:one' },
		bundledDependencies: { e: 'catalog:five' },
	});
	expect(refs({ [file]: text })).toStrictEqual([
		{ catalog: 'one', name: 'a', file, section: 'dependencies' },
		{ catalog: 'two', name: 'b', file, section: 'devDependencies' },
		{ catalog: 'three', name: 'c', file, section: 'peerDependencies' },
		{ catalog: 'four', name: 'd', file, section: 'optionalDependencies' },
	]);
});

test('порядок: package.json в порядке repo.packages, затем overrides рабочей области и корневого package.json', () => {
	expect(
		refs({
			'packages/a/package.json': '{ "dependencies": { "a": "catalog:dev" } }',
			'pnpm-workspace.yaml': `${HEAD}overrides:\n  w: catalog:dev\n`,
			'package.json':
				'{ "dependencies": { "r": "catalog:dev" }, "pnpm": { "overrides": { "o": "catalog:dev" } } }',
		}),
	).toStrictEqual([
		{ catalog: 'dev', name: 'r', file: 'package.json', section: 'dependencies' },
		{ catalog: 'dev', name: 'a', file: 'packages/a/package.json', section: 'dependencies' },
		{ catalog: 'dev', name: 'w', file: 'pnpm-workspace.yaml', section: 'overrides' },
		{ catalog: 'dev', name: 'o', file: 'package.json', section: 'overrides' },
	]);
});

test.each<[string, string | undefined]>([
	['catalog:', 'default'],
	['catalog:default', 'default'],
	['catalog: dev ', 'dev'],
	['workspace:*', undefined],
	['^1.0.0', undefined],
	['npm:catalog:dev', undefined],
])('catalogRef: %p — каталог %p', (spec, catalog) => {
	expect(catalogRef(spec)).toBe(catalog);
});

test('ссылок не дают версия, workspace, не-строка и раздел, который не словарь', () => {
	const text = JSON.stringify({
		dependencies: { a: 'workspace:*', b: '^1.0.0', c: 5, d: null, e: 'catalog:' },
		devDependencies: null,
		peerDependencies: 'catalog:dev',
	});
	expect(names({ 'packages/a/package.json': text })).toStrictEqual(['e ← default']);
});

test.each([
	['ms', 'ms'],
	['ms@2', 'ms'],
	['q@2', 'q'],
	['foo>ms', 'ms'],
	['foo@>=1>ms', 'ms'],
	['foo@1 || >=2>ms@<3', 'ms'],
	['foo@^1 |>2>ms', 'ms'],
	['@a/b', '@a/b'],
	['@a/b@1>@c/d@>=2', '@c/d'],
])('overrides: ключ %s — имя %s', (key, name) => {
	const text = `${HEAD}overrides:\n  '${key}': catalog:dev\n`;
	expect(names({ 'pnpm-workspace.yaml': text })).toStrictEqual([`${name} ← dev`]);
	const pnpm = JSON.stringify({ pnpm: { overrides: { [key]: 'catalog:dev' } } });
	expect(names({ 'package.json': pnpm })).toStrictEqual([`${name} ← dev`]);
});

test('overrides: версия, пустое значение, ключ-список и чужой ключ верхнего уровня ссылок не дают', () => {
	const text = `${HEAD}overrides:\n  a: 1.0.0\n  b:\n  ? [x]\n  : catalog:dev\n  c: 'catalog:'\npackageExtensions:\n  d: catalog:dev\n`;
	expect(names({ 'pnpm-workspace.yaml': text })).toStrictEqual(['c ← default']);
});

test('overrides под ссылкой YAML читаются', () => {
	const text = `${HEAD}shared: &s\n  a: &v catalog:dev\n  b: *v\noverrides: *s\n`;
	expect(names({ 'pnpm-workspace.yaml': text })).toStrictEqual(['a ← dev', 'b ← dev']);
});

test('pnpm.overrides вложенного package.json не читается', () => {
	const text = '{ "pnpm": { "overrides": { "ms": "catalog:dev" } } }';
	expect(refs({ 'packages/a/package.json': text })).toStrictEqual([]);
	expect(names({ 'package.json': text })).toStrictEqual(['ms ← dev']);
});

test.each<[string, Parameters<typeof testRepo>[1], boolean]>([
	['все разобраны', { 'packages/a/package.json': '{}' }, true],
	['корневой не разобран', { 'package.json': '{' }, false],
	['вложенный не разобран', { 'packages/a/package.json': '{' }, false],
	[
		'вложенный не прочитан',
		{ 'packages/a/package.json': { failed: ioError('EACCES', 'denied') } },
		false,
	],
	['pnpm-workspace.yaml не разобран', { 'pnpm-workspace.yaml': 'a: [' }, true],
	['pnpm-workspace.yaml не прочитан', { 'pnpm-workspace.yaml': { failed: new Error('x') } }, true],
])('refsKnown: %s — %p', (_, files, known) => {
	expect(refsKnown(testRepo(canon, files))).toBe(known);
});
