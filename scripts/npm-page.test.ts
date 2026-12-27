// Страница пакета на npm собирается из самого пакета: README.md рядом с package.json, `description`, `keywords`
// и `repository`. Корневой README туда не попадает — без этой проверки `@alxwlw/stack` и движок вышли с пустыми
// страницами.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { releasePackages } from '../packages/engine/src/release.ts';

const ROOT = join(import.meta.dir, '..');
const PUBLISHED = releasePackages(ROOT).filter((p) => p.published);

interface Manifest {
	description?: unknown;
	keywords?: unknown;
	repository?: { directory?: unknown };
}

test('есть что проверять', () => {
	expect(PUBLISHED.length).toBeGreaterThan(0);
});

describe.each(PUBLISHED.map((p) => [p.name, p.dir] as const))('%s', (name, dir) => {
	const path = (file: string) => join(ROOT, 'packages', dir, file);
	const manifest = JSON.parse(readFileSync(path('package.json'), 'utf8')) as Manifest;

	test('README.md начинается с имени пакета', () => {
		expect(existsSync(path('README.md'))).toBe(true);
		expect(readFileSync(path('README.md'), 'utf8').split('\n')[0]).toBe(`# ${name}`);
	});

	test('description непустой', () => {
		expect(manifest.description).toBeString();
		expect(manifest.description).not.toBe('');
	});

	test('keywords — непустые строки без повторов', () => {
		const keywords = manifest.keywords as string[];
		expect(keywords).toBeArray();
		expect(keywords.length).toBeGreaterThan(0);
		expect(keywords.filter((k) => typeof k !== 'string' || k.trim() === '')).toEqual([]);
		expect(new Set(keywords).size).toBe(keywords.length);
	});

	test('repository.directory ведёт в каталог пакета', () => {
		expect(manifest.repository?.directory).toBe(`packages/${dir}`);
	});
});
