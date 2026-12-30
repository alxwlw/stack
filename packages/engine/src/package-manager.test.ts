import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { check, plan, syncRepo } from './check.ts';
import { planRepo, repoDir, testCanon, testRepo } from './testkit.ts';

// The pnpm pin of testCanon (10.99.0) differs from the real canon pin: otherwise a constant hardcoded
// in package-manager.ts would go unnoticed. The expectations below depend on it, so it is set explicitly.
const canon = testCanon({ pins: { node: '26.8.1', pnpm: '10.99.0' } });

// The packageManager drift of a repository whose package.json is packageJson (null means no file).
const drift = (packageJson: string | null) =>
	plan(testRepo(canon, { 'package.json': packageJson }), canon).filter(
		(f) => f.code === 'package-manager',
	);

function packageManagerOf(dir: string): unknown {
	return (
		JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { packageManager?: unknown }
	).packageManager;
}

test('packageManager at another pnpm version is drift, sync sets the canon pin', () => {
	const json = '{ "name": "r", "packageManager": "pnpm@11.1.2" }\n';
	expect(
		drift(json).map((d) => [
			d.code,
			d.target,
			// There are no subject fields: the table in exceptions.ts gives the .prototools address.
			['file', 'catalog', 'name'].filter((k) => k in d),
		]),
	).toEqual([['package-manager', 'package.json:packageManager', []]]);
	const dir = repoDir({ 'package.json': json });
	expect(syncRepo(dir, canon, []).applied.map((d) => [d.code, d.fix])).toEqual([
		['package-manager', 'package.json packageManager: pnpm@11.1.2 → pnpm@10.99.0'],
	]);
	expect(packageManagerOf(dir)).toBe('pnpm@10.99.0');
	expect(planRepo(dir, canon)).toEqual([]);
});

test('a +sha512 suffix on the same version is not drift', () => {
	expect(drift('{ "packageManager": "pnpm@10.99.0+sha512.abc123" }')).toEqual([]);
});

test('no field, another package manager, no package.json: the rule is silent', () => {
	expect(drift('{ "name": "r" }')).toEqual([]);
	expect(drift('{ "packageManager": "bun@1.4.2" }')).toEqual([]);
	expect(drift(null)).toEqual([]);
});

test('unreadable package.json: the rule is silent, the only finding is unreadable-file from the loader', () => {
	const repo = testRepo(canon, { 'package.json': '{ nope' });
	expect(plan(repo, canon)).toEqual([]);
	expect(check(repo, canon, []).map((f) => [f.code, f.target])).toEqual([
		['unreadable-file', 'package.json'],
	]);
});

test('sync changes one line: 4-space indentation and key order are kept', () => {
	const before =
		'{\n    "name": "r",\n    "packageManager": "pnpm@11.1.2",\n    "private": true\n}\n';
	const dir = repoDir({ 'package.json': before });
	syncRepo(dir, canon, []);
	expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(
		before.replace('pnpm@11.1.2', 'pnpm@10.99.0'),
	);
});
