import { expect, test } from 'bun:test';

import { catalogRef, catalogRefs, refsKnown } from './catalog-refs.ts';
import { ioError, testCanon, testRepo } from './testkit.ts';

const canon = testCanon();
const HEAD = 'packages:\n  - packages/*\n';
const refs = (files: Parameters<typeof testRepo>[1]) => catalogRefs(testRepo(canon, files));
const names = (files: Parameters<typeof testRepo>[1]) =>
	refs(files).map((r) => `${r.name} ← ${r.catalog}`);

test('a reference in each of the four sections of a nested package.json carries its own section', () => {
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

test('order: package.json files in repo.packages order, then overrides of the workspace and of the root package.json', () => {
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
])('catalogRef: %p gives catalog %p', (spec, catalog) => {
	expect(catalogRef(spec)).toBe(catalog);
});

test('a version, workspace, a non-string and a section that is not a map give no references', () => {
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
])('overrides: the key %s gives the name %s', (key, name) => {
	const text = `${HEAD}overrides:\n  '${key}': catalog:dev\n`;
	expect(names({ 'pnpm-workspace.yaml': text })).toStrictEqual([`${name} ← dev`]);
	const pnpm = JSON.stringify({ pnpm: { overrides: { [key]: 'catalog:dev' } } });
	expect(names({ 'package.json': pnpm })).toStrictEqual([`${name} ← dev`]);
});

test('overrides: a version, an empty value, a list key and another top-level key give no references', () => {
	const text = `${HEAD}overrides:\n  a: 1.0.0\n  b:\n  ? [x]\n  : catalog:dev\n  c: 'catalog:'\npackageExtensions:\n  d: catalog:dev\n`;
	expect(names({ 'pnpm-workspace.yaml': text })).toStrictEqual(['c ← default']);
});

test('overrides behind a YAML alias are read', () => {
	const text = `${HEAD}shared: &s\n  a: &v catalog:dev\n  b: *v\noverrides: *s\n`;
	expect(names({ 'pnpm-workspace.yaml': text })).toStrictEqual(['a ← dev', 'b ← dev']);
});

test('pnpm.overrides of a nested package.json is not read', () => {
	const text = '{ "pnpm": { "overrides": { "ms": "catalog:dev" } } }';
	expect(refs({ 'packages/a/package.json': text })).toStrictEqual([]);
	expect(names({ 'package.json': text })).toStrictEqual(['ms ← dev']);
});

test.each<[string, Parameters<typeof testRepo>[1], boolean]>([
	['all parse', { 'packages/a/package.json': '{}' }, true],
	['the root one does not parse', { 'package.json': '{' }, false],
	['a nested one does not parse', { 'packages/a/package.json': '{' }, false],
	[
		'a nested one is not read',
		{ 'packages/a/package.json': { failed: ioError('EACCES', 'denied') } },
		false,
	],
	['pnpm-workspace.yaml does not parse', { 'pnpm-workspace.yaml': 'a: [' }, true],
	['pnpm-workspace.yaml is not read', { 'pnpm-workspace.yaml': { failed: new Error('x') } }, true],
])('refsKnown: %s — %p', (_, files, known) => {
	expect(refsKnown(testRepo(canon, files))).toBe(known);
});
