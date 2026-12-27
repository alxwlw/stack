import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readCanonSource } from '@alxwlw/stack-engine/internal/canon.ts';
import { isOwnPackage } from '@alxwlw/stack-engine/internal/own-packages.ts';
import { served } from '@alxwlw/stack-engine/internal/testkit.ts';
import { expect, test } from 'bun:test';

import { loadCanon, OWNER_CANON, OWNER_SOURCE } from './testkit-owner.ts';

test('настоящий канон: repo-rules среди своих пакетов, все они в версии stack', () => {
	const own = loadCanon({ profile: 'node', with: [], exceptions: [] }).ownPackages;
	expect(own.map((p) => p.name)).toContain('@alxwlw/repo-rules');
	expect([...new Set(own.map((p) => p.version))]).toStrictEqual([OWNER_SOURCE.manifest.version]);
});

test('настоящий канон: движок и repo-rules — свои пакеты версией манифеста, их ждёт sync-pr', () => {
	const v = OWNER_SOURCE.manifest.version;
	const own = loadCanon({ profile: 'node', with: [], exceptions: [] }).ownPackages;
	expect(
		own.filter((p) => p.name === '@alxwlw/stack-engine' || p.name === '@alxwlw/repo-rules'),
	).toStrictEqual([
		{ name: '@alxwlw/repo-rules', version: v },
		{ name: '@alxwlw/stack-engine', version: v },
	]);
	expect(served(OWNER_SOURCE)).toContain(`served @alxwlw/stack-engine@${v}`);
});

test('OWNER_SOURCE.manifest.version — version из packages/stack/package.json', () => {
	const pkg = JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf8')) as {
		version: string;
	};
	expect(OWNER_SOURCE.manifest.version).toBe(pkg.version);
	expect(OWNER_SOURCE.manifest.version).toMatch(/^\d+\.\d+\.\d+/);
});

test.each([...OWNER_SOURCE.settings.profiles])(
	'canonFor: ownPackages не зависят от профиля %s и групп',
	(profile) => {
		const base = loadCanon({ profile: 'node', with: [], exceptions: [] }).ownPackages;
		expect(base.length).toBeGreaterThan(0);
		const source = readCanonSource(OWNER_CANON);
		const withAll = [...source.groups.catalogs, ...source.settings.groups];
		expect(withAll.length).toBeGreaterThan(0);
		expect(loadCanon({ profile, with: [], exceptions: [] }).ownPackages).toStrictEqual(base);
		expect(loadCanon({ profile, with: withAll, exceptions: [] }).ownPackages).toStrictEqual(base);
	},
);

test('настоящие настройки канона: свои пакеты — scope @alxwlw/', () => {
	expect(OWNER_SOURCE.settings.ownPackages).toStrictEqual(['@alxwlw/']);
	expect(isOwnPackage(OWNER_SOURCE.settings.ownPackages, '@alxwlw/stack')).toBe(true);
	expect(isOwnPackage(OWNER_SOURCE.settings.ownPackages, '@alxwlx/stack')).toBe(false);
});
