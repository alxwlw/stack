import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';

import { main } from './main.mjs';
import { cleanup, repo } from './testkit.ts';

function call(argv: string[], out?: (s: string) => void) {
	const o: string[] = [];
	const e: string[] = [];
	const code = main(argv, {}, out ?? ((s) => o.push(s)), (s) => e.push(s));
	return { code, out: o, err: e };
}

afterAll(cleanup);

test('main: for a removed assertion the red diff names the way out in a hint line', () => {
	const r = repo({ 'a.test.ts': 'expect(1);\nexpect(2);\n' });
	r.git('checkout', '-q', '-b', 'feat');
	r.write({ 'a.test.ts': 'expect(1);\n' });
	r.commit('weaken');
	const red = call(['-C', r.root, 'diff', '--base', 'main']);
	expect(red.code).toBe(1);
	expect(red.out).toContain(
		'hint  intended? add a commit trailer "Tests-Removed: <reason>" in the range',
	);
});

test('main: a directory outside git gives code 2 and one "repo-rules: …" line, without an exception', () => {
	const r = call(['-C', mkdtempSync(join(tmpdir(), 'rr-main-')), 'check']);
	expect(r.code).toBe(2);
	expect(r.out).toStrictEqual([]);
	expect(r.err).toHaveLength(1);
	expect(r.err[0]).toStartWith('repo-rules: git rev-parse failed');
});

test('main: an unknown flag gives code 2, the line starts with "repo-rules: " and carries the usage', () => {
	const r = call(['check', '--nope']);
	expect(r.code).toBe(2);
	expect(r.err).toHaveLength(1);
	expect(r.err[0]).toStartWith('repo-rules: ');
	expect(r.err[0]).toContain('repo-rules [-C <dir>] check [--json]');
});

test('main: --version gives code 0 and the version from the package.json of the package', () => {
	const pkg = JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf8')) as {
		version: string;
	};
	expect(call(['--version'])).toStrictEqual({ code: 0, out: [pkg.version], err: [] });
});

test('main: an error that is not RepoRulesError gives "internal error" and code 2', () => {
	const r = call(['--version'], () => {
		throw new Error('boom');
	});
	expect(r.code).toBe(2);
	expect(r.err).toHaveLength(1);
	expect(r.err[0]).toStartWith('repo-rules: internal error: Error: boom');
});
