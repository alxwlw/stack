import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { expect, test } from 'bun:test';

const ROOT = join(import.meta.dir, '..');
const SELF = relative(ROOT, import.meta.path);

// In package tests `docs/*.md` is fixture data of a model consumer repository
// (its specs and plans), not a link to the documents of this repository.
const FIXTURE_TESTS = /^packages\/.+\.test\.ts$/;

// `-z`: a name with a non-ASCII character would otherwise arrive quoted and stay unread.
function trackedFiles(): string[] {
	const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
	return out
		.split('\0')
		.filter((f) => f.length > 0)
		.filter((f) => f !== SELF); // the sample patterns in the test names of this file are not links
}

function textOf(file: string): string | undefined {
	try {
		return readFileSync(join(ROOT, file), 'utf8');
	} catch {
		return undefined; // an unreadable (binary) file holds no link
	}
}

test('every docs/*.md link leads to an existing file', () => {
	const broken: string[] = [];
	for (const file of trackedFiles().filter((f) => !FIXTURE_TESTS.test(f))) {
		const text = textOf(file);
		if (text === undefined) continue;
		for (const m of text.matchAll(/\bdocs\/[\w./-]+\.md\b/g)) {
			if (!existsSync(join(ROOT, m[0]))) broken.push(`${file}: ${m[0]}`);
		}
	}
	expect(broken).toEqual([]);
});

// Package tests are read here too: a comment in them links to a section like any other.
test('every link docs/release.md, «section» or docs/release.md, "section" names an existing heading', () => {
	const release = readFileSync(join(ROOT, 'docs', 'release.md'), 'utf8');
	const headings = new Set([...release.matchAll(/^#{2,3} (.+)$/gm)].map((m) => m[1]));
	const checked: string[] = [];
	const broken: string[] = [];
	for (const file of trackedFiles()) {
		const text = textOf(file);
		if (text === undefined) continue;
		for (const m of text.matchAll(/docs\/release\.md, (?:«([^»]+)»|"([^"]+)")/g)) {
			const link = `${file}: ${m[1] ?? m[2]}`;
			checked.push(link);
			if (!headings.has(m[1] ?? m[2])) broken.push(link);
		}
	}
	expect(broken).toEqual([]);
	// Control: a pattern that stops seeing a quote style or a file loses one of these links and would pass vacuously.
	expect(checked).toEqual(
		expect.arrayContaining([
			'packages/engine/src/release.test.ts: Why the rollout job skips install',
			'tests/release.test.ts: Why the rollout job skips install',
			'.github/workflows/sync.yml: Rollout',
			'.github/workflows/publish.yml: Move the floating v1 tag',
		]),
	);
});
