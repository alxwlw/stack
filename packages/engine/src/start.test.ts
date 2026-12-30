// The command entry under node (start.mjs): a probe entry in a temporary directory does under bun what
// PROBE_MODE says, and under node calls start. Processes are awaited only on events: a stdout line or an exit.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

import { expect, test } from 'bun:test';

import { bunEnv } from './start.mjs';
import { fakeBin, ROOT, testEnv } from './testkit.ts';
import { ACME_ENTRY, runAcme } from './testkit-acme.ts';

const TIMEOUT = 20_000;
// The real node binary: a version manager wrapper would take the test's signal on itself.
const NODE = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).stdout.trim();
const START = join(ROOT, 'packages', 'engine', 'src', 'start.mjs');

// The 30 s timer only guards against an orphaned child, the test does not wait for it.
const PROBE = `#!/usr/bin/env node
import { start } from '${START}';

if (process.versions.bun) {
	const mode = process.env.PROBE_MODE;
	if (mode === 'flood') {
		process.stdout.write('x'.repeat(200_000));
	} else if (mode === 'hold' || mode === 'catch') {
		if (mode === 'catch') {
			for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(7));
		}
		setTimeout(() => process.exit(99), 30_000);
		console.log('ready ' + process.pid);
	} else {
		console.log(JSON.stringify(process.argv.slice(2)));
		process.exitCode = Number(process.env.PROBE_CODE ?? '0');
	}
} else {
	await start(new URL('..', import.meta.url));
}
`;

const PACKAGE = mkdtempSync(join(tmpdir(), 'stack-start-'));
mkdirSync(join(PACKAGE, 'canon'));
mkdirSync(join(PACKAGE, 'src'));
writeFileSync(join(PACKAGE, 'canon', 'settings.json'), '{ "command": "acme" }\n');
const ENTRY = join(PACKAGE, 'src', 'cli.mjs');
writeFileSync(ENTRY, PROBE);

function run(args: string[], env: Record<string, string> = {}) {
	const r = spawnSync(NODE, [ENTRY, ...args], { env: testEnv(env), encoding: 'utf8' });
	return { code: r.status, out: r.stdout, err: r.stderr };
}

// A PATH of one directory: it holds a link to node and whatever the test puts there itself.
function bareDir(): string {
	const dir = mkdtempSync(join(tmpdir(), 'stack-path-'));
	symlinkSync(NODE, join(dir, 'node'));
	return dir;
}

test(
	'arguments reach the command as is: a space, an empty one, a flag',
	() => {
		const r = run(['a b', '', '--x=1']);
		expect(r.out).toBe('["a b","","--x=1"]\n');
		expect(r.code).toBe(0);
	},
	TIMEOUT,
);

test.each([0, 1, 2])(
	'the command exit code %d is the exit code of the entry',
	(code) => {
		expect(run([], { PROBE_CODE: String(code) }).code).toBe(code);
	},
	TIMEOUT,
);

test(
	'200000 bytes of output reach the pipe whole',
	() => {
		const r = spawnSync('sh', ['-c', '"$0" "$1" | wc -c', NODE, ENTRY], {
			env: testEnv({ PROBE_MODE: 'flood' }),
			encoding: 'utf8',
		});
		expect(r.stdout.trim()).toBe('200000');
	},
	TIMEOUT,
);

test(
	'bun is not on PATH: one line in stderr and exit code 2',
	() => {
		const r = run([], { PATH: bareDir() });
		expect(r.out).toBe('');
		expect(r.err).toBe(
			'acme needs Bun on PATH, and it is not there. Install it: https://bun.sh/docs/installation\n',
		);
		expect(r.code).toBe(2);
	},
	TIMEOUT,
);

test(
	'bun on PATH does not start: a line with the error code and exit code 2',
	() => {
		const dir = bareDir();
		writeFileSync(join(dir, 'bun'), '#!/bin/sh\n');
		chmodSync(join(dir, 'bun'), 0o644);
		const r = run([], { PATH: dir });
		expect(r.out).toBe('');
		expect(r.err).toBe('acme could not start Bun: EACCES\n');
		expect(r.code).toBe(2);
	},
	TIMEOUT,
);

test(
	'a bun wrapper without the needed version: its text and its code are visible',
	() => {
		const r = run([], fakeBin({ bun: 'echo "not installed" >&2\nexit 7' }).env);
		expect(r.err).toBe('not installed\n');
		expect(r.code).toBe(7);
	},
	TIMEOUT,
);

// node ignores SIGPIPE: the entry survives its own signal, and the code stays the one it set beforehand.
test(
	'the child is killed by a signal that does not kill the entry: code 128 + signal number',
	() => {
		expect(run([], fakeBin({ bun: 'kill -PIPE $$' }).env).code).toBe(141);
	},
	TIMEOUT,
);

// The proto tool layout: <home>/tools/node/<version>/bin and a shared globals/bin next to the versions.
const TOOL = 'node';
const PROTO_HOME = realpathSync(mkdtempSync(join(tmpdir(), 'stack-proto-')));
const BIN = join(PROTO_HOME, 'tools', TOOL, '20.0.0', 'bin');
const GLOBALS = join(PROTO_HOME, 'tools', TOOL, 'globals', 'bin');
const PROTO_LINK = join(mkdtempSync(join(tmpdir(), 'stack-proto-link-')), 'proto');
mkdirSync(BIN, { recursive: true });
mkdirSync(GLOBALS, { recursive: true });
symlinkSync(PROTO_HOME, PROTO_LINK);

const paths = (...entries: string[]): string => entries.join(delimiter);
const shimmed = (PATH: string, version = '20.0.0') => ({
	PROTO_SHIM_NAME: TOOL,
	PROTO_NODE_VERSION: version,
	PATH,
	KEEP: '1',
});
const restored = (PATH: string) => ({ PROTO_SHIM_NAME: TOOL, PATH, KEEP: '1' });

test.each([
	[
		'the node and globals directories of the shim are dropped, one standing further stays',
		[BIN, GLOBALS, '/x', BIN],
		['/x', BIN],
	],
	[
		'globals not right after node belongs to the user and stays',
		[BIN, '/x', GLOBALS],
		['/x', GLOBALS],
	],
	['other directories got in front of the shim', ['/x', BIN, GLOBALS, '/y'], ['/x', '/y']],
	[
		'PATH names the directory through a symbolic link',
		[
			join(PROTO_LINK, 'tools', TOOL, '20.0.0', 'bin'),
			join(PROTO_LINK, 'tools', TOOL, 'globals', 'bin'),
			'/x',
		],
		['/x'],
	],
])('the environment of the node shim: %s', (_name, before, after) => {
	const env = shimmed(paths(...before));
	expect(bunEnv(env, join(BIN, TOOL))).toStrictEqual(restored(paths(...after)));
	expect(env).toStrictEqual(shimmed(paths(...before)));
});

test('the node shim environment without PATH: the variable is dropped, PATH does not appear', () => {
	const env = { PROTO_SHIM_NAME: TOOL, PROTO_NODE_VERSION: '20.0.0' };
	expect(bunEnv(env, join(BIN, TOOL))).toStrictEqual({ PROTO_SHIM_NAME: TOOL });
});

test('the node shim environment while another node runs: the variable is dropped, PATH is unchanged', () => {
	const path = paths(BIN, GLOBALS, '/x');
	expect(bunEnv(shimmed(path, '24.0.0'), join(BIN, TOOL))).toStrictEqual(restored(path));
});

test.each<[string, Record<string, string>]>([
	['no shim', { PROTO_NODE_VERSION: '20.0.0', PATH: BIN }],
	[
		'the shim of another tool',
		{ PROTO_SHIM_NAME: 'pnpm', PROTO_NODE_VERSION: '20.0.0', PATH: BIN },
	],
	['the node shim without its version', { PROTO_SHIM_NAME: TOOL, PATH: BIN }],
])('%s: the environment is the same', (_name, env) => {
	const before = { ...env };
	const after = bunEnv(env, join(BIN, TOOL));
	expect(after).toBe(env);
	expect(after).toStrictEqual(before);
});

test(
	'bun gets the environment without what the node shim added',
	() => {
		const bun = fakeBin({ bun: 'echo "${PROTO_NODE_VERSION-unset}"\necho "$PATH"' });
		const r = run([], {
			PROTO_SHIM_NAME: TOOL,
			// The version directory of the real node is the one above its bin.
			PROTO_NODE_VERSION: basename(dirname(dirname(NODE))),
			PATH: paths(dirname(NODE), bun.env.PATH),
		});
		expect(r.out).toBe(`unset\n${bun.env.PATH}\n`);
		expect(r.code).toBe(0);
	},
	TIMEOUT,
);

const alive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

// Sends a signal to the entry once the child says it is ready; answers with how the entry ended and whether the child is alive.
async function signalled(mode: 'catch' | 'hold', signal: NodeJS.Signals) {
	const parent = spawn(NODE, [ENTRY], {
		env: testEnv({ PROBE_MODE: mode }),
		stdio: ['ignore', 'pipe', 'inherit'],
	});
	const exit = once(parent, 'exit');
	let pid = 0;
	try {
		for await (const line of createInterface({ input: parent.stdout })) {
			pid = Number(/^ready (\d+)$/.exec(line)?.[1]);
			break;
		}
		parent.kill(signal);
		const [code, killedBy] = await exit;
		return { code, killedBy, ready: pid > 0, childAlive: alive(pid) };
	} finally {
		parent.kill('SIGKILL');
		if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL');
	}
}

test.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
	'%s sent to the entry reaches the child: the child exits with 7, and so does the entry',
	async (signal) => {
		expect(await signalled('catch', signal)).toStrictEqual({
			code: 7,
			killedBy: null,
			ready: true,
			childAlive: false,
		});
	},
	TIMEOUT,
);

test.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
	'%s kills the child: the entry is killed by the same signal, no child is left',
	async (signal) => {
		expect(await signalled('hold', signal)).toStrictEqual({
			code: null,
			killedBy: signal,
			ready: true,
			childAlive: false,
		});
	},
	TIMEOUT,
);

test(
	'an entry reached through a link from another directory, as from node_modules/.bin, finds its canon',
	() => {
		const repo = mkdtempSync(join(tmpdir(), 'stack-link-repo-'));
		const link = join(mkdtempSync(join(tmpdir(), 'stack-link-')), 'acme');
		symlinkSync(ACME_ENTRY, link);
		const direct = runAcme(['check'], repo);
		const linked = spawnSync(NODE, [link, 'check'], {
			cwd: repo,
			env: testEnv(),
			encoding: 'utf8',
		});
		expect(direct.code).toBe(2);
		expect(direct.err).toContain('.acme.jsonc');
		expect(linked.stderr).toBe(direct.err);
		expect(linked.status).toBe(2);
	},
	TIMEOUT,
);
