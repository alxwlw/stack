/**
 * No name of a private organization or consumer repository in this repository. It is public, and every tracked file is
 * visible, not only what ships in the npm packages. The list holds names that identify an organization or a repository,
 * not ordinary words, and it holds their hashes: this file is public too. Two directories are excluded: they hold
 * internal documents that stay out of the public history.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

const ROOT = join(import.meta.dir, '..');

// Internal documents, never part of the public history.
const EXCLUDED_PREFIXES = ['docs/plans/', 'docs/specs/'];

// Identifiers only: the name of an organization, a consumer repository or its plugin. SHA-256 of the name in lower case:
// `printf %s <name> | sha256sum`.
const BANNED = new Set([
	'e8e36096a72403b2b76f43eb3f9f97f7f7694202b1088c4bc14b5a76b340ccc6',
	'bac982b01e5221d984e4c6f5b0a60776071845feef081077cd0c3ff70d9d9003',
	'331d4d489238a9c1235552432a281910a7e696a3d5b3be876c4c29075a9d5810',
	'5ec7e59536622e7bf23312a8e409435260696d1be11e72d26832049868ef42f2',
	'7e542874dafc353f457e15db9d96910462164284b71e73ea6d64ac83d3b7405f',
	'd58dfe7dd8d6c8ccfd70ebf85e86caf46f8c14ba2baced3722317c3e498fb4c9',
	'9907c7d43a4c9c4436f263b6673df69ed0ff6d23bd83a162b695ee254b4cfc27',
	'274dd3aee8569d7d03a76653c947f2a33240446224364ca3274432b30ffe074f',
	'b5b7e654272697c2962e4ba4d5b580520bef064c7aafd440cfe5ae8cf648aca6',
	'662b14341986922956f901b2704706508dbbaf671b3d3e2d7be3e2aa3347c60e',
]);

// The longest name the guard finds: `one-two-three` has three parts.
const MAX_PARTS = 3;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const hashes = new Map<string, string>();

/** The hash of a candidate; the same words repeat across the files, so each one is hashed once. */
function hashOf(candidate: string): string {
	const known = hashes.get(candidate);
	if (known !== undefined) return known;
	const hash = sha256(candidate);
	hashes.set(candidate, hash);
	return hash;
}

/**
 * The first name of the list in a line, as it is written there. A hash finds whole names only, so every run of words
 * joined by `-` or `.` is tried part by part: `x-one-two` holds `one-two`, while `one-twofold` and `one_two` do not.
 */
function bannedIn(line: string, banned: ReadonlySet<string>): string | undefined {
	for (const [run] of line.matchAll(/\w+(?:[-.]\w+)*/g)) {
		const parts = [...run.matchAll(/\w+/g)];
		for (const [i, first] of parts.entries()) {
			for (const last of parts.slice(i, i + MAX_PARTS)) {
				const name = run.slice(first.index, last.index + last[0].length);
				if (banned.has(hashOf(name.toLowerCase()))) return name;
			}
		}
	}
	return undefined;
}

function trackedFiles(): string[] {
	const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
	// `-z`: a name with a non-ASCII character arrives as it is, not quoted.
	return out
		.split('\0')
		.filter((f) => f.length > 0)
		.filter((f) => !EXCLUDED_PREFIXES.some((p) => f.startsWith(p)));
}

test('the published surface (git-tracked, minus docs/plans and docs/specs) holds no names of private organizations or consumer repositories', () => {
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
			const name = bannedIn(lines[i] ?? '', BANNED);
			if (name) hits.push(`${file}:${i + 1}: "${name}" — ${lines[i]?.trim()}`);
		}
	}
	expect(hits).toEqual([]);
});

test('every entry of the list is a SHA-256', () => {
	expect(BANNED.size).toBeGreaterThan(0);
	expect([...BANNED].filter((hash) => !/^[0-9a-f]{64}$/.test(hash))).toStrictEqual([]);
});

describe('the guard finds a whole name', () => {
	const banned = new Set(['acme', 'umbrella-corp', 'one-two-three'].map(sha256));

	test.each([
		['acme', 'acme'],
		['see https://github.com/Umbrella-Corp/app', 'Umbrella-Corp'],
		['"@acme/canon": "1.0.0"', 'acme'],
		['`the-umbrella-corp-app`', 'umbrella-corp'],
		['acme.example.com', 'acme'],
		['x.one-two-three.y', 'one-two-three'],
		['an ordinary acme, twice: umbrella-corp', 'acme'],
	])('%s', (line, name) => {
		expect(bannedIn(line, banned)).toBe(name);
	});

	test.each(['', 'acmes', 'my_acme', 'umbrella corp', 'umbrella_corp', 'umbrella-corporation'])(
		'not in "%s"',
		(line) => {
			expect(bannedIn(line, banned)).toBeUndefined();
		},
	);
});
