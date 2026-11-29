import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { readCanonSource } from '../../engine/src/canon.ts';
import { isOwnPackage } from '../../engine/src/own-packages.ts';
import { loadCanon, OWNER_CANON, OWNER_SOURCE } from './testkit-owner.ts';

test('настоящий канон: repo-rules среди своих пакетов, все они в версии stack', () => {
	const own = loadCanon({ profile: 'node', with: [], exceptions: [] }).ownPackages;
	expect(own.map((p) => p.name)).toContain('@alxwlw/repo-rules');
	expect([...new Set(own.map((p) => p.version))]).toStrictEqual([OWNER_SOURCE.manifest.version]);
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
