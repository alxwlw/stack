import { expect, test } from 'bun:test';

import { isOwnPackage, ownPackages } from './own-packages.ts';
import { ACME_MANIFEST, ACME_SETTINGS, TEST_SETTINGS } from './testkit-sources.ts';

const manifest = {
	name: '@test/stack',
	version: '1.2.3',
	dependencies: { '@test/repo-rules': '1.0.7', yaml: '^2.9.1' },
};

test('ownPackages: @test/* entries of the dev catalog, then the @test/* dependencies of the package at the exact version written there', () => {
	const dev = { '@test/stack': '1.2.3', oxlint: '1.94.0', '@test/tsconfig': '1.2.3' };
	expect(ownPackages(dev, manifest, TEST_SETTINGS.ownPackages)).toStrictEqual([
		{ name: '@test/stack', version: '1.2.3' },
		{ name: '@test/tsconfig', version: '1.2.3' },
		{ name: '@test/repo-rules', version: '1.0.7' },
	]);
});

test('ownPackages: a non-exact string in dependencies gives the package version', () => {
	const m = {
		name: '@test/stack',
		version: '1.2.3',
		dependencies: { '@test/repo-rules': 'workspace:*' },
	};
	expect(ownPackages({}, m, TEST_SETTINGS.ownPackages)).toStrictEqual([
		{ name: '@test/repo-rules', version: '1.2.3' },
	]);
});

const depending = (spec: string) => ({
	name: '@test/stack',
	version: '1.2.3',
	dependencies: { '@test/repo-rules': spec },
});

test.each(['1.0.7', '1.0.7-rc.1'])(
	'ownPackages: an exact version %p in dependencies is the own package version',
	(spec) => {
		expect(ownPackages({}, depending(spec), TEST_SETTINGS.ownPackages)).toStrictEqual([
			{ name: '@test/repo-rules', version: spec },
		]);
	},
);

test.each(['^1.0.7', '~1.0.7', '1.x', 'workspace:*', 'workspace:1.0.7', 'catalog:dev', ''])(
	'ownPackages: %p in dependencies is not an exact version, the package version is taken',
	(spec) => {
		expect(ownPackages({}, depending(spec), TEST_SETTINGS.ownPackages)).toStrictEqual([
			{ name: '@test/repo-rules', version: '1.2.3' },
		]);
	},
);

test('ownPackages: a name in the catalog and in dependencies is one entry with the catalog version', () => {
	expect(
		ownPackages({ '@test/repo-rules': '1.0.0' }, depending('1.0.7'), TEST_SETTINGS.ownPackages),
	).toStrictEqual([{ name: '@test/repo-rules', version: '1.0.0' }]);
});

test('ownPackages: no dev catalog, no dependencies', () => {
	expect(
		ownPackages(undefined, { name: '@test/stack', version: '1.2.3' }, TEST_SETTINGS.ownPackages),
	).toStrictEqual([]);
	expect(ownPackages(undefined, manifest, TEST_SETTINGS.ownPackages)).toStrictEqual([
		{ name: '@test/repo-rules', version: '1.0.7' },
	]);
});

test('own packages follow the canon patterns: a scope prefix and an exact name', () => {
	const dev = {
		'@acme/lint': '1.0.0',
		'acme-engine': '2.0.0',
		'acme-engine-extra': '2.0.0',
		'@acmex/y': '1.0.0',
		'@test/tsconfig': '9.9.9',
	};
	const own = ownPackages(dev, ACME_MANIFEST, ACME_SETTINGS.ownPackages);
	expect(own).toStrictEqual([
		{ name: '@acme/lint', version: '1.0.0' },
		{ name: 'acme-engine', version: '2.0.0' },
		{ name: '@acme/utils', version: '3.0.0' },
	]);
	expect(own).toHaveLength(3);
});

test('an empty pattern list means no own packages', () => {
	expect(ownPackages({ '@acme/lint': '1.0.0' }, ACME_MANIFEST, [])).toStrictEqual([]);
});

test.each([
	['@acme/lint', true],
	['acme-engine', true],
	['@acmex/y', false],
	['acme-engine-extra', false],
	['acme', false],
])('isOwnPackage(%s) = %p', (name, expected) => {
	expect(isOwnPackage(ACME_SETTINGS.ownPackages, name)).toBe(expected);
});
