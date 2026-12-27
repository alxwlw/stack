/**
 * Контракт пакета канона с пакетом движка: прямые зависимости. Общая версия — в cross-release.test.ts, то, что
 * движок не зависит от канона, — в tests/.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { isOwnPackage } from '@alxwlw/stack-engine/internal/own-packages.ts';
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

const ENGINE = read(dirname(Bun.resolveSync('@alxwlw/stack-engine/package.json', OWNER_PACKAGE)));
const CANON = read(OWNER_PACKAGE);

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
