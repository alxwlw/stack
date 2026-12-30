import { spawnSync } from 'node:child_process';

import { expect, test } from 'bun:test';

import { tmpRoot } from './guardrails-tmp.ts';

const CASES: [NodeJS.ProcessEnv, string][] = [
	[{ TMPDIR: '/a/b' }, '/a/b'],
	[{ TMPDIR: '/a/b/' }, '/a/b'],
	[{ TMPDIR: '/a/b//' }, '/a/b/'],
	[{ TMPDIR: '/' }, '/'],
	[{ TMPDIR: 'rel/x/' }, 'rel/x'],
	[{ TMPDIR: '', TMP: '/t/' }, '/t'],
	[{ TMP: '', TEMP: '/e' }, '/e'],
	[{ TMPDIR: '/a', TMP: '/t', TEMP: '/e' }, '/a'],
	[{ TMP: '/t', TEMP: '/e' }, '/t'],
	[{}, '/tmp'],
];

// The runtime: what os.tmpdir() prints in a child process with this environment.
function runtimeTmpdir(env: NodeJS.ProcessEnv): string {
	const r = spawnSync(
		process.execPath,
		['-e', "process.stdout.write(require('node:os').tmpdir())"],
		{
			env: { PATH: process.env.PATH ?? '', ...env },
			encoding: 'utf8',
		},
	);
	return r.stdout;
}

test.each(CASES)('tmpRoot(%j) = %j and matches os.tmpdir of the runtime', (env, expected) => {
	expect(tmpRoot(env)).toBe(expected);
	expect(runtimeTmpdir(env)).toBe(expected);
});
