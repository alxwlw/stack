// The npm page of a package is built from the package itself: README.md next to package.json, `description`, `keywords`
// and `repository`. The root README does not get there: without this check the canon package and the engine shipped with empty
// pages.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { AUTHOR_COMMANDS } from '../packages/engine/src/author.ts';
import { releasePackages } from '../packages/engine/src/release.ts';

const ROOT = join(import.meta.dir, '..');
const PUBLISHED = releasePackages(ROOT).filter((p) => p.published);

interface Manifest {
	description?: unknown;
	keywords?: unknown;
	repository?: { directory?: unknown };
}

test('there is something to check', () => {
	expect(PUBLISHED.length).toBeGreaterThan(0);
});

describe.each(PUBLISHED.map((p) => [p.name, p.dir] as const))('%s', (name, dir) => {
	const path = (file: string) => join(ROOT, 'packages', dir, file);
	const manifest = JSON.parse(readFileSync(path('package.json'), 'utf8')) as Manifest;

	test('README.md starts with the package name', () => {
		expect(existsSync(path('README.md'))).toBe(true);
		expect(readFileSync(path('README.md'), 'utf8').split('\n')[0]).toBe(`# ${name}`);
	});

	test('description is not empty', () => {
		expect(manifest.description).toBeString();
		expect(manifest.description).not.toBe('');
	});

	test('keywords are non-empty strings without repeats', () => {
		const keywords = manifest.keywords as string[];
		expect(keywords).toBeArray();
		expect(keywords.length).toBeGreaterThan(0);
		expect(keywords.filter((k) => typeof k !== 'string' || k.trim() === '')).toEqual([]);
		expect(new Set(keywords).size).toBe(keywords.length);
	});

	test('repository.directory points to the package directory', () => {
		expect(manifest.repository?.directory).toBe(`packages/${dir}`);
	});
});

// The page is what a canon author reads before installing: a command missing there is found only through --help.
test('the page of the engine names every command of `stack-engine`', () => {
	const page = readFileSync(join(ROOT, 'packages/engine/README.md'), 'utf8');
	const section = page.split('\n## ').find((s) => s.startsWith('`stack-engine`')) ?? '';
	const commands = Object.keys(AUTHOR_COMMANDS);
	expect(commands).toContain('create');
	expect(
		commands.filter((c) => !new RegExp(`(?:\\bstack-engine |\`)${c}\\b`).test(section)),
	).toStrictEqual([]);
});
