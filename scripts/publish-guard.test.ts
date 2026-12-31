/**
 * No name of a private organization or consumer repository in this repository. It is public, and every tracked file is
 * visible, not only what ships in the npm packages. The list holds names that identify an organization or a repository,
 * not ordinary words. Two directories are excluded: they hold internal documents that stay out of the public history.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { expect, test } from 'bun:test';

const ROOT = join(import.meta.dir, '..');
const SELF = relative(ROOT, import.meta.path);

// Internal documents, never part of the public history.
const EXCLUDED_PREFIXES = ['docs/plans/', 'docs/specs/'];

// Identifiers only: the name of an organization, a consumer repository or its plugin.
const BANNED_NAMES = [
	'liqcx',
	'liqu-fi',
	'yevaops',
	'ops-platform',
	'dev-agent',
	'combat-log',
	'combat-strength',
	'orbat',
	'kwenta',
	'synthetix',
];

function bannedPattern(): RegExp {
	const alts = BANNED_NAMES.map((w) => w.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&'));
	return new RegExp(`\\b(?:${alts.join('|')})\\b`, 'gi');
}

function trackedFiles(): string[] {
	const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
	// `-z`: a name with a non-ASCII character arrives as it is, not quoted.
	return out
		.split('\0')
		.filter((f) => f.length > 0)
		.filter((f) => !EXCLUDED_PREFIXES.some((p) => f.startsWith(p)))
		.filter((f) => f !== SELF); // this file's own banned-list data, not a leak
}

test('the published surface (git-tracked, minus docs/plans and docs/specs) holds no names of private organizations or consumer repositories', () => {
	const pattern = bannedPattern();
	const hits: string[] = [];
	for (const file of trackedFiles()) {
		let text: string;
		try {
			text = readFileSync(join(ROOT, file), 'utf8');
		} catch {
			continue; // binary or unreadable — not a text leak
		}
		const lines = text.split('\n');
		for (let i = 0; i < lines.length; i++) {
			pattern.lastIndex = 0;
			const m = pattern.exec(lines[i] ?? '');
			if (m) hits.push(`${file}:${i + 1}: "${m[0]}" — ${lines[i]?.trim()}`);
		}
	}
	expect(hits).toEqual([]);
});
