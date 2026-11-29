import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { readCanonSource } from './canon.ts';
import { readCanonPackage } from './canon-package.ts';
import type { CanonSettings } from './canon-settings.ts';
import { StackConfigError } from './config.ts';
import { repoDir } from './testkit.ts';
import { OWNER_CANON, OWNER_PACKAGE } from './testkit-owner.ts';
import {
	ACME_PACKAGE_JSON,
	rulesWithout,
	TEST_PACKAGE_JSON,
	TEST_SETTINGS,
} from './testkit-sources.ts';

// Каталог канона: настройки, одна запись манифеста на все профили, пины и каталог dev.
const canonDirWith = (settings: CanonSettings, dev: Record<string, string> = {}): string =>
	repoDir({
		'settings.json': JSON.stringify(settings),
		'manifest.json': JSON.stringify({
			files: [{ src: 'files/prototools', dest: '.prototools', appliesTo: settings.profiles }],
		}),
		'files/prototools': 'node = "25.4.1"\npnpm = "10.99.0"\n',
		'catalogs.json': JSON.stringify({ dev }),
	});

const BASE: CanonSettings = { ...TEST_SETTINGS, rules: rulesWithout('canon-not-extended') };
const read = (manifest: unknown, settings: CanonSettings = BASE, dev?: Record<string, string>) =>
	readCanonSource({ dir: canonDirWith(settings, dev), manifest });

test('readCanonPackage: dir — canon/ рядом с package.json, manifest — разобранный package.json', () => {
	const root = repoDir({ 'package.json': JSON.stringify(ACME_PACKAGE_JSON) });
	expect(readCanonPackage(root)).toStrictEqual({
		dir: join(root, 'canon'),
		manifest: ACME_PACKAGE_JSON,
	});
	expect(OWNER_CANON.dir).toBe(join(OWNER_PACKAGE, 'canon'));
	expect((OWNER_CANON.manifest as { name: string }).name).toBe('@alxwlw/stack');
});

test('readCanonPackage: нет package.json или он не JSON — ошибка пакета канона с именем файла', () => {
	expect(() => readCanonPackage(repoDir({}))).toThrow(/^canon package: .*package\.json/);
	expect(() => readCanonPackage(repoDir({ 'package.json': '{ nope' }))).toThrow(
		'canon package: package.json does not parse as JSON',
	);
});

test('readCanonSource: manifest — name, version и dependencies пакета канона, прочие поля отброшены', () => {
	expect(read(TEST_PACKAGE_JSON).manifest).toStrictEqual({
		name: '@alxwlw/stack',
		version: '0.0.0',
	});
	const deps = { '@alxwlw/repo-rules': '0.0.0' };
	expect(
		read({ ...TEST_PACKAGE_JSON, dependencies: deps, scripts: { x: 'y' } }).manifest,
	).toStrictEqual({ name: '@alxwlw/stack', version: '0.0.0', dependencies: deps });
});

const BIN_SHAPE = 'canon package: "bin" must map command names to files';
const NAME_SHAPE = 'canon package: "name" must be a package name';
const VERSION_SHAPE = 'canon package: "version" must be a non-empty string';
const DEPS_SHAPE = 'canon package: "dependencies" must map package names to version strings';
test.each([
	['не объект', null, 'canon package: package.json must be an object'],
	['нет name', { ...TEST_PACKAGE_JSON, name: undefined }, NAME_SHAPE],
	['name с пробелом', { ...TEST_PACKAGE_JSON, name: 'a b' }, NAME_SHAPE],
	['name — scope без имени', { ...TEST_PACKAGE_JSON, name: '@alxwlw/' }, NAME_SHAPE],
	['пустая version', { ...TEST_PACKAGE_JSON, version: '' }, VERSION_SHAPE],
	['version числом', { ...TEST_PACKAGE_JSON, version: 1 }, VERSION_SHAPE],
	['dependencies массивом', { ...TEST_PACKAGE_JSON, dependencies: [] }, DEPS_SHAPE],
	['версия зависимости числом', { ...TEST_PACKAGE_JSON, dependencies: { x: 1 } }, DEPS_SHAPE],
	['нет bin', { ...TEST_PACKAGE_JSON, bin: undefined }, BIN_SHAPE],
	['bin строкой', { ...TEST_PACKAGE_JSON, bin: 'src/cli.ts' }, BIN_SHAPE],
	['bin с числом', { ...TEST_PACKAGE_JSON, bin: { stack: 1 } }, BIN_SHAPE],
	[
		'bin без команды настроек',
		{ ...TEST_PACKAGE_JSON, bin: { other: 'src/cli.ts' } },
		'canon package: "bin" has no "stack" command, which "command" in the canon settings names',
	],
])('package.json пакета канона: %s — ошибка', (_name, manifest, message) => {
	expect(() => read(manifest)).toThrow(message);
});

test('образец ownPackages находит имя пакета, запись dev или зависимость — иначе ошибка', () => {
	const own = (ownPackages: string[]): CanonSettings => ({ ...BASE, ownPackages });
	expect(() => read(TEST_PACKAGE_JSON, own(['@alxwlw/', '@alxwlv/']))).toThrow(
		'canon settings: "ownPackages[1]" ("@alxwlv/") matches neither the canon package, a dev catalog entry nor a dependency of the canon package',
	);
	expect(read(TEST_PACKAGE_JSON, own(['@alxwlw/'])).manifest.name).toBe('@alxwlw/stack');
	expect(
		read(TEST_PACKAGE_JSON, own(['@alxwlw/', '@x/']), { '@x/lint': '1.0.0' }).settings.ownPackages,
	).toHaveLength(2);
	expect(
		read(
			{ ...TEST_PACKAGE_JSON, dependencies: { 'acme-engine': '1.0.0' } },
			own(['@alxwlw/', 'acme-engine']),
		).settings.ownPackages,
	).toHaveLength(2);
});

test('нарушение package.json — обычная Error, не StackConfigError', () => {
	let caught: unknown;
	try {
		read({ ...TEST_PACKAGE_JSON, name: undefined });
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(Error);
	expect(caught).not.toBeInstanceOf(StackConfigError);
});

test.each(['toString', 'constructor'])(
	'bin: команда %s не находится среди унаследованных свойств объекта',
	(command) => {
		expect(() => read(TEST_PACKAGE_JSON, { ...BASE, command })).toThrow(
			`canon package: "bin" has no "${command}" command, which "command" in the canon settings names`,
		);
	},
);
