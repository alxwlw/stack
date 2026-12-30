import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { BARE, gitRepo, isolateGitConfig, repoDir, runStack } from './testkit.ts';
import { ACME_CANON } from './testkit-acme.ts';

// Commands on a directory: the command function on stand-in ports, real code writes the files. The environment
// is only what the test passed; no cli.mjs process runs (the end-to-end set is cli.test.ts).
const TOKEN_ENV = { GH_TOKEN: 'secret-token', STACK_APP_SLUG: 'acme-bot' };
const WEB_REPO = { ...BARE, '.acme.jsonc': '{ "profile": "web" }' };

test('init creates the configuration, a repeated init is code 2', async () => {
	const dir = repoDir(BARE);
	expect((await runStack(['init', '--profile', 'web'], dir, { canon: ACME_CANON })).code).toBe(0);
	expect((await runStack(['init', '--profile', 'web'], dir, { canon: ACME_CANON })).code).toBe(2);
});

test('check without .acme.jsonc: code 2 with a hint', async () => {
	const dir = repoDir(BARE);
	const r = await runStack(['check'], dir, { canon: ACME_CANON });
	expect(r.code).toBe(2);
	expect(r.err).toContain('acme init');
});

test('sync-pr --base without a value: code 2, the parseArgs message, files untouched', async () => {
	const dir = repoDir({ '.acme.jsonc': '{ "profile": "web" }' });
	// --repo after --base gives "argument is ambiguous": parseArgs reads it as the flag's value.
	const r = await runStack(['sync-pr', '--base', '--repo', dir], dir, {
		env: TOKEN_ENV,
		canon: ACME_CANON,
	});
	expect(r.code).toBe(2);
	expect(r.err).toContain("Option '--base' argument is ambiguous");
	expect(readdirSync(dir)).toEqual(['.acme.jsonc']);
});

describe('sync-pr on stand-in ports', () => {
	let restore: () => void;
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => restore());

	test('environment set, no .acme.jsonc: code 2 from sync, not from the environment check', async () => {
		const r = await runStack(['sync-pr'], repoDir(BARE), { env: TOKEN_ENV, canon: ACME_CANON });
		expect(r.code).toBe(2);
		expect(r.err).not.toContain('sync-pr needs');
		expect(r.err).toContain('acme init');
	});

	test('proto not found: code 127 in the step message', async () => {
		// The process port answers 127 to `proto install`; the line "sync-pr: proto: …" is the adapter's job,
		// sync-pr-port.test.ts holds it ("a command not on PATH").
		const r = await runStack(['sync-pr', '--no-install'], repoDir(WEB_REPO), {
			env: TOKEN_ENV,
			ports: { run: (cmd) => (cmd === 'proto' ? 127 : 0) },
			canon: ACME_CANON,
		});
		expect(r.code).toBe(1);
		expect(r.err).toContain('`proto install` exited with 127');
	});

	test('--no-install: pnpm is not called', async () => {
		const { dir } = gitRepo(WEB_REPO);
		const r = await runStack(['sync-pr', '--no-install'], dir, {
			env: TOKEN_ENV,
			canon: ACME_CANON,
		});
		expect(r.code, r.err).toBe(0);
		expect(r.journal).toContain('proto install');
		expect(
			r.journal.filter((l) => l.startsWith('pnpm install') || l.startsWith('pnpm dedupe')),
		).toStrictEqual([]);
	});
});

test('init without --profile: code 2', async () => {
	const dir = repoDir(BARE);
	const r = await runStack(['init'], dir, { canon: ACME_CANON });
	expect(r.code).toBe(2);
	expect(r.err).toContain('--profile');
	expect(existsSync(join(dir, '.acme.jsonc'))).toBe(false);
});

test('init with an invalid --profile: code 2, no file created', async () => {
	const dir = repoDir(BARE);
	const r = await runStack(['init', '--profile', 'banana'], dir, { canon: ACME_CANON });
	expect(r.code).toBe(2);
	expect(r.err).toContain('banana');
	expect(existsSync(join(dir, '.acme.jsonc'))).toBe(false);
});

test('.acme.jsonc with a syntax error: check and sync give code 2', async () => {
	const dir = repoDir(BARE);
	writeFileSync(join(dir, '.acme.jsonc'), '{ nope');
	const checked = await runStack(['check'], dir, { canon: ACME_CANON });
	expect(checked.code).toBe(2);
	expect(checked.err).toContain('JSONC');
	expect((await runStack(['sync'], dir, { canon: ACME_CANON })).code).toBe(2);
});

test('.acme.jsonc with an unknown key: check and sync give code 2, one line, sync writes nothing', async () => {
	const dir = repoDir(BARE);
	writeFileSync(join(dir, '.acme.jsonc'), '{ "profile": "web", "wiht": ["libs"] }');
	const checked = await runStack(['check'], dir, { canon: ACME_CANON });
	expect(checked.code).toBe(2);
	expect(checked.err).toContain('unknown key "wiht"');
	expect(checked.err.trim().split('\n')).toHaveLength(1);
	expect((await runStack(['sync'], dir, { canon: ACME_CANON })).code).toBe(2);
	expect(existsSync(join(dir, '.editorconfig'))).toBe(false);
});

test('an unknown flag: code 2, no unhandled exception', async () => {
	const dir = repoDir(BARE);
	const r = await runStack(['sync', '--bogus'], dir, { canon: ACME_CANON });
	expect(r.code).toBe(2);
	expect(r.err).toContain('bogus');
	// In process this is "one error line without a path": a cli.mjs stack trace cannot occur, the assertion keeps the shape.
	expect(r.err).not.toContain('cli.mjs');
});

test('init with a missing --repo: code 2, no stack trace', async () => {
	const missing = join(repoDir(BARE), 'nope');
	const r = await runStack(['init', '--profile', 'web', '--repo', missing], repoDir(BARE), {
		canon: ACME_CANON,
	});
	expect(r.code).toBe(2);
	expect(r.err).toBe(`--repo does not exist: ${missing}\n`);
	expect(r.err).not.toContain('cli.mjs');
	expect(r.err).not.toContain('ENOENT');
});

test('sync with an exception on a file: file untouched, an allowed line, check gives code 0', async () => {
	const dir = repoDir(BARE);
	writeFileSync(
		join(dir, '.acme.jsonc'),
		'{ "profile": "web", "with": [], "exceptions": [{ "file": ".editorconfig", "reason": "own indent" }] }',
	);
	writeFileSync(join(dir, '.editorconfig'), 'own\n');
	const synced = await runStack(['sync'], dir, { canon: ACME_CANON });
	expect(synced.code).toBe(0);
	expect(synced.out).not.toContain('updated .editorconfig');
	expect(synced.err).toContain('allowed (own indent): .editorconfig');
	expect(readFileSync(join(dir, '.editorconfig'), 'utf8')).toBe('own\n');
	expect((await runStack(['check'], dir, { canon: ACME_CANON })).code).toBe(0);
});

test('check and sync with a typo in "with": code 2, the error names the group', async () => {
	const dir = repoDir(BARE);
	writeFileSync(join(dir, '.acme.jsonc'), '{ "profile": "web", "with": ["moon-task"] }');
	for (const command of ['check', 'sync']) {
		const r = await runStack([command], dir, { canon: ACME_CANON });
		expect(r.code).toBe(2);
		expect(r.err).toContain('unknown group "moon-task"');
		expect(r.err).not.toContain('cli.mjs');
	}
});

test('init with an unknown --with: code 2, no file created', async () => {
	const dir = repoDir(BARE);
	const r = await runStack(['init', '--profile', 'web', '--with', 'moon-task'], dir, {
		canon: ACME_CANON,
	});
	expect(r.code).toBe(2);
	expect(existsSync(join(dir, '.acme.jsonc'))).toBe(false);
});

describe('peers-baseline on stand-in ports', () => {
	test('peers-baseline without .acme.jsonc: code 2 with the acme init hint', async () => {
		const r = await runStack(['peers-baseline'], repoDir(BARE), { canon: ACME_CANON });
		expect(r.code).toBe(2);
		expect(r.err).toContain('acme init');
	});
});

test('init and check reject a "with" typo with the same line', async () => {
	const initDir = repoDir(BARE);
	const init = await runStack(['init', '--profile', 'web', '--with', 'typo'], initDir, {
		canon: ACME_CANON,
	});
	const checkDir = repoDir(BARE);
	writeFileSync(join(checkDir, '.acme.jsonc'), '{ "profile": "web", "with": ["typo"] }');
	const check = await runStack(['check'], checkDir, { canon: ACME_CANON });
	expect(init.code).toBe(2);
	expect(check.code).toBe(2);
	const line = (err: string) => err.split('\n').find((l) => l.includes('unknown group'));
	expect(line(init.err)).toContain('unknown group "typo" in "with", expected one of: ');
	expect(line(init.err)).toBe(line(check.err));
});
