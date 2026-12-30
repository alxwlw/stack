import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';

import { spawnRunner } from './guardrails-port.ts';

// The environment the test gives the launch: the adapter knows no tools and passes it on as is.
const ENV = {
	PATH: process.env.PATH ?? '/usr/bin:/bin',
	HADOLINT_IGNORE: 'DL3000',
	SHELLCHECK_OPTS: '-x',
	GITLEAKS_CONFIG: 'a',
	YAMLLINT_CONFIG_FILE: 'c',
	GIT_CONFIG_COUNT: '0',
	KEEP_ME: '1',
};

const dirs: string[] = [];
const dir = () => {
	const d = mkdtempSync(join(tmpdir(), 'guardrails-port-'));
	dirs.push(d);
	return d;
};

afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

test('cwd defaults to the root, the call cwd wins', () => {
	const root = dir();
	const other = dir();
	const run = spawnRunner(root);
	expect(run('sh', ['-c', 'pwd -P'], undefined, ENV).out).toBe(`${realpathSync(root)}\n`);
	expect(run('sh', ['-c', 'pwd -P'], other, ENV).out).toBe(`${realpathSync(other)}\n`);
});

test('the environment reaches the process as given', () => {
	const r = spawnRunner(dir())('env', ['-0'], undefined, ENV);
	expect(r.code).toBe(0);
	const seen: Record<string, string> = {};
	for (const entry of r.out.split('\0')) {
		const i = entry.indexOf('=');
		if (i > 0) seen[entry.slice(0, i)] = entry.slice(i + 1);
	}
	expect(seen).toStrictEqual(ENV);
});

test('a failure to start gives -1 and the reason in stderr', () => {
	const r = spawnRunner(dir())('no-such-cmd-guardrails', [], undefined, ENV);
	expect(r.code).toBe(-1);
	expect(r.out).toBe('');
	expect(r.err).toStartWith('no-such-cmd-guardrails: ');
});
