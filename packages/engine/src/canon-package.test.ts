import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { readCanonSource } from './canon.ts';
import { readCanonPackage } from './canon-package.ts';
import type { CanonSettings } from './canon-settings.ts';
import { StackConfigError } from './config.ts';
import { repoDir } from './testkit.ts';
import {
	ACME_PACKAGE_JSON,
	rulesWithout,
	TEST_PACKAGE_JSON,
	TEST_SETTINGS,
} from './testkit-sources.ts';

// A canon directory: settings, one manifest entry for all profiles, pins and the dev catalog.
const canonDirWith = (settings: CanonSettings, dev: Record<string, string> = {}): string =>
	repoDir({
		'settings.json': JSON.stringify(settings),
		'manifest.json': JSON.stringify({
			files: [{ src: 'files/prototools', dest: '.prototools', appliesTo: settings.profiles }],
		}),
		'files/prototools': 'node = "25.4.1"\npnpm = "10.99.0"\n',
		'catalogs.json': JSON.stringify({ dev }),
	});

const BASE: CanonSettings = {
	...TEST_SETTINGS,
	rules: rulesWithout('canon-not-extended', 'toolchain-pin'),
};
const read = (manifest: unknown, settings: CanonSettings = BASE, dev?: Record<string, string>) =>
	readCanonSource({ dir: canonDirWith(settings, dev), manifest });

test('readCanonPackage: dir is canon/ next to package.json, manifest is the parsed package.json of a fake canon', () => {
	const root = repoDir({ 'package.json': JSON.stringify(ACME_PACKAGE_JSON) });
	expect(readCanonPackage(root)).toStrictEqual({
		dir: join(root, 'canon'),
		manifest: ACME_PACKAGE_JSON,
	});
});

test('readCanonPackage: a missing or non-JSON package.json is a canon package error with the file name', () => {
	expect(() => readCanonPackage(repoDir({}))).toThrow(/^canon package: .*package\.json/);
	expect(() => readCanonPackage(repoDir({ 'package.json': '{ nope' }))).toThrow(
		'canon package: package.json does not parse as JSON',
	);
});

test('readCanonSource: manifest holds name, version and dependencies of the canon package, other fields are dropped', () => {
	expect(read(TEST_PACKAGE_JSON).manifest).toStrictEqual({
		name: '@test/stack',
		version: '0.0.0',
	});
	const deps = { '@test/repo-rules': '0.0.0' };
	expect(
		read({ ...TEST_PACKAGE_JSON, dependencies: deps, scripts: { x: 'y' } }).manifest,
	).toStrictEqual({ name: '@test/stack', version: '0.0.0', dependencies: deps });
});

const BIN_SHAPE = 'canon package: "bin" must map command names to files';
const NAME_SHAPE = 'canon package: "name" must be a package name';
const VERSION_SHAPE = 'canon package: "version" must be a non-empty string';
const DEPS_SHAPE = 'canon package: "dependencies" must map package names to version strings';
test.each([
	['not an object', null, 'canon package: package.json must be an object'],
	['no name', { ...TEST_PACKAGE_JSON, name: undefined }, NAME_SHAPE],
	['name with a space', { ...TEST_PACKAGE_JSON, name: 'a b' }, NAME_SHAPE],
	['name is a scope without a name', { ...TEST_PACKAGE_JSON, name: '@test/' }, NAME_SHAPE],
	['empty version', { ...TEST_PACKAGE_JSON, version: '' }, VERSION_SHAPE],
	['version as a number', { ...TEST_PACKAGE_JSON, version: 1 }, VERSION_SHAPE],
	['dependencies as an array', { ...TEST_PACKAGE_JSON, dependencies: [] }, DEPS_SHAPE],
	[
		'a dependency version as a number',
		{ ...TEST_PACKAGE_JSON, dependencies: { x: 1 } },
		DEPS_SHAPE,
	],
	['no bin', { ...TEST_PACKAGE_JSON, bin: undefined }, BIN_SHAPE],
	['bin as a string', { ...TEST_PACKAGE_JSON, bin: 'src/cli.mjs' }, BIN_SHAPE],
	['bin with a number', { ...TEST_PACKAGE_JSON, bin: { stack: 1 } }, BIN_SHAPE],
	[
		'bin without the command of the settings',
		{ ...TEST_PACKAGE_JSON, bin: { other: 'src/cli.mjs' } },
		'canon package: "bin" has no "stack" command, which "command" in the canon settings names',
	],
])('canon package package.json: %s is an error', (_name, manifest, message) => {
	expect(() => read(manifest)).toThrow(message);
});

test('an ownPackages pattern finds the package name, a dev entry or a dependency, otherwise an error', () => {
	const own = (ownPackages: string[]): CanonSettings => ({ ...BASE, ownPackages });
	expect(() => read(TEST_PACKAGE_JSON, own(['@test/', '@tset/']))).toThrow(
		'canon settings: "ownPackages[1]" ("@tset/") matches neither the canon package, a dev catalog entry nor a dependency of the canon package',
	);
	expect(read(TEST_PACKAGE_JSON, own(['@test/'])).manifest.name).toBe('@test/stack');
	expect(
		read(TEST_PACKAGE_JSON, own(['@test/', '@x/']), { '@x/lint': '1.0.0' }).settings.ownPackages,
	).toHaveLength(2);
	expect(
		read(
			{ ...TEST_PACKAGE_JSON, dependencies: { 'acme-engine': '1.0.0' } },
			own(['@test/', 'acme-engine']),
		).settings.ownPackages,
	).toHaveLength(2);
});

test('a package.json violation is a plain Error, not a StackConfigError', () => {
	let caught: unknown;
	try {
		read({ ...TEST_PACKAGE_JSON, name: undefined });
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(Error);
	expect(caught).not.toBeInstanceOf(StackConfigError);
});

// `toString` is rejected by the command name check (canon-settings.test.ts): of inherited names `constructor` passes it.
test.each(['constructor'])(
	'bin: command %s is not found among the inherited object properties',
	(command) => {
		expect(() => read(TEST_PACKAGE_JSON, { ...BASE, command })).toThrow(
			`canon package: "bin" has no "${command}" command, which "command" in the canon settings names`,
		);
	},
);
