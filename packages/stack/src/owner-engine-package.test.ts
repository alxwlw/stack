/**
 * Контракты между пакетом канона и пакетом движка: версия, прямые зависимости, направление
 * зависимости. Движок читает канон из пакета, который ему передали, и сам канона не импортирует.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { isOwnPackage } from '@alxwlw/stack-engine/internal/own-packages.ts';
import { ROOT } from '@alxwlw/stack-engine/internal/testkit.ts';
import { expect, test } from 'bun:test';

import { OWNER_PACKAGE, OWNER_SOURCE } from './testkit-owner.ts';

type Manifest = {
	name: string;
	version: string;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
};

const read = (dir: string): Manifest =>
	JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;

const ENGINE = read(join(ROOT, 'packages', 'engine'));
const CANON = read(OWNER_PACKAGE);

test('движок и канон — одна версия, движок — прямая зависимость канона этой версией', () => {
	expect(ENGINE.version).toBe(CANON.version);
	expect(CANON.dependencies?.['@alxwlw/stack-engine']).toBe(CANON.version);
});

test('каждая зависимость scope у движка — прямая зависимость пакета канона той же версии', () => {
	const own = Object.keys(ENGINE.dependencies ?? {}).filter((n) =>
		isOwnPackage(OWNER_SOURCE.settings.ownPackages, n),
	);
	expect(own).toContain('@alxwlw/repo-rules');
	expect(
		own.filter(
			(n) =>
				ENGINE.dependencies?.[n] !== CANON.version || CANON.dependencies?.[n] !== CANON.version,
		),
	).toStrictEqual([]);
});

test('движок не зависит от пакета канона', () => {
	const fields = [
		'dependencies',
		'devDependencies',
		'peerDependencies',
		'optionalDependencies',
	] as const;
	expect(
		fields.flatMap((f) => Object.keys(ENGINE[f] ?? {})).filter((n) => n === CANON.name),
	).toStrictEqual([]);
});
