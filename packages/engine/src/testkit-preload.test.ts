import { spawn } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { fakeBin, git, ROOT, testEnv } from './testkit.ts';

// The child suite: prints its tmpdir() and creates directories, at the top level of the module and inside a test.
// PRELOAD_READY: write tmpdir() into that file and wait for a signal; PRELOAD_LATE: create one more directory a second
// after the start; PRELOAD_FAIL: fail.
const PROBE = `import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

console.log('TMP=' + tmpdir());
mkdtempSync(join(tmpdir(), 'probe-load-'));

test('probe', async () => {
	mkdtempSync(join(tmpdir(), 'probe-test-'));
	const ready = process.env.PRELOAD_READY;
	if (ready !== undefined) {
		writeFileSync(ready, tmpdir() + '\\n');
		await Bun.sleep(60_000);
	}
	if (process.env.PRELOAD_LATE !== undefined) {
		// A safety net: if bun started closing on garbage collection the watchdog pipe that nobody references, the root
		// would vanish here. Today (1.5.0) collection does not close the pipe.
		Bun.gc(true);
		await Bun.sleep(1000);
		mkdtempSync(join(tmpdir(), 'probe-late-'));
	}
	expect(process.env.PRELOAD_FAIL).toBeUndefined();
}, 90_000);
`;

const TIMEOUT = 20_000;
const HOUR = 3_600_000;

// The child run's own TMPDIR and the suite file next to it: TMPDIR must hold nothing but the run root.
function sandbox(name = 'tmp'): { base: string; tmp: string; probe: string } {
	const base = mkdtempSync(join(tmpdir(), 'stack-pre-'));
	const tmp = join(base, name);
	mkdirSync(tmp);
	const probe = join(base, 'probe.test.ts');
	writeFileSync(probe, PROBE);
	return { base, tmp, probe };
}

// stdout is a pipe the watchdog inherits: the end of the stream comes after the cleanup, no separate wait is needed.
function run(
	probes: string | string[],
	tmp: string,
	flags: string[] = [],
	env: Record<string, string> = {},
) {
	const r = Bun.spawnSync(['bun', 'test', ...flags, ...[probes].flat()], {
		cwd: ROOT,
		env: testEnv({ TMPDIR: tmp, ...env }),
	});
	return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

function aged(path: string, hours: number): void {
	const at = new Date(Date.now() - hours * HOUR);
	utimesSync(path, at, at);
}

async function until(done: () => boolean): Promise<void> {
	const deadline = Date.now() + 5000;
	while (!done() && Date.now() < deadline) await Bun.sleep(10);
}

// An sh that does not start at once: the file manages to finish, and bun kills the watchdog that has not detached yet.
const SLOW_SH = fakeBin({ sh: 'sleep 0.3\nexec /bin/sh "$@"' }).env;

type Ending = {
	name: string;
	flags: string[];
	env: Record<string, string>;
	code: number;
	dir: string;
	files: number;
};

test.each<Ending>([
	{ name: 'green', flags: [], env: {}, code: 0, dir: 'tmp', files: 1 },
	{
		name: 'red under --bail',
		flags: ['--bail'],
		env: { PRELOAD_FAIL: '1' },
		code: 1,
		dir: 'tmp',
		files: 1,
	},
	{ name: '--rerun-each 2', flags: ['--rerun-each', '2'], env: {}, code: 0, dir: 'tmp', files: 1 },
	{ name: 'TMPDIR with a space in its name', flags: [], env: {}, code: 0, dir: 't m p', files: 1 },
	// Under these flags bun runs the preload for every file and kills its descendants after the file.
	{ name: '--isolate', flags: ['--isolate'], env: {}, code: 0, dir: 'tmp', files: 3 },
	{
		name: '--isolate, the watchdog sh starts slowly',
		flags: ['--isolate'],
		env: SLOW_SH,
		code: 0,
		dir: 'tmp',
		files: 3,
	},
	{ name: '--parallel=2', flags: ['--parallel=2'], env: {}, code: 0, dir: 'tmp', files: 3 },
])(
	'a run leaves no directory: $name',
	async ({ flags, env, code, dir, files }) => {
		const { base, tmp, probe } = sandbox(dir);
		const more = Array.from({ length: files - 1 }, (_, i) => join(base, `probe${i}.test.ts`));
		for (const path of more) writeFileSync(path, PROBE);
		const r = run([probe, ...more], tmp, flags, env);
		expect(r.code, r.err).toBe(code);
		// Under --parallel the output of the files arrives in stderr.
		const root = /^TMP=(.*)$/m.exec(`${r.out}\n${r.err}`)?.[1] ?? '';
		expect(dirname(root)).toBe(tmp);
		expect(basename(root)).toMatch(/^stack-test-[A-Za-z0-9]{6}$/);
		// Under --parallel the watchdog holds the pipe of a worker process, not this one: the end of the stream does not wait for the cleanup.
		if (flags.includes('--parallel=2')) await until(() => readdirSync(tmp).length === 0);
		expect(readdirSync(tmp)).toStrictEqual([]);
	},
	TIMEOUT,
);

test(
	'the root stays while the run goes on',
	() => {
		const { tmp, probe } = sandbox();
		const r = run(probe, tmp, [], { PRELOAD_LATE: '1' });
		expect(r.code, r.err).toBe(0);
		expect(readdirSync(tmp)).toStrictEqual([]);
	},
	TIMEOUT,
);

describe('SIGKILL in the middle of a run', () => {
	// The group of a child run that has not been signalled yet.
	let live: number | undefined;
	afterEach(() => {
		if (live === undefined) return;
		try {
			process.kill(-live, 'SIGKILL');
		} catch {
			// The group is already gone: the run ended by itself.
		}
		live = undefined;
	});

	test.each([
		{ name: 'a signal to the process', sign: 1 },
		{ name: 'a signal to the group', sign: -1 },
	])(
		'no directory is left: $name',
		async ({ sign }) => {
			const { base, tmp, probe } = sandbox();
			const ready = join(base, 'ready');
			const child = spawn('bun', ['test', probe], {
				cwd: ROOT,
				env: testEnv({ TMPDIR: tmp, PRELOAD_READY: ready }),
				detached: true,
				stdio: 'ignore',
			});
			const pid = child.pid;
			if (pid === undefined) throw new Error('the child run did not start');
			live = pid;
			const written = () => (existsSync(ready) ? readFileSync(ready, 'utf8') : '');
			await until(() => written().endsWith('\n'));
			const root = written().trim();
			expect(dirname(root)).toBe(tmp);
			expect(existsSync(root)).toBe(true);
			process.kill(sign * pid, 'SIGKILL');
			live = undefined;
			await until(() => !existsSync(root));
			expect(existsSync(root)).toBe(false);
			expect(readdirSync(tmp)).toStrictEqual([]);
		},
		TIMEOUT,
	);
});

test(
	'the next run removes a root older than a day and leaves the rest alone',
	() => {
		const { tmp, probe } = sandbox();
		for (const [name, hours] of [
			['stack-test-old000', 25],
			['stack-test-new000', 23],
			['other-old', 25],
		] as const) {
			mkdirSync(join(tmp, name, 'in'), { recursive: true });
			writeFileSync(join(tmp, name, 'in', 'f'), name);
			aged(join(tmp, name), hours);
		}
		// Not a name from mkdtemp: the cleanup did not create such a thing and does not touch it.
		writeFileSync(join(tmp, 'stack-test-file.log'), '');
		aged(join(tmp, 'stack-test-file.log'), 25);
		// Both anchors of the name: a tail longer than six characters and a foreign prefix.
		for (const name of ['stack-test-results', 'my-stack-test-old000']) {
			mkdirSync(join(tmp, name));
			aged(join(tmp, name), 25);
		}
		const r = run(probe, tmp);
		expect(r.code, r.err).toBe(0);
		expect(readdirSync(tmp).toSorted()).toStrictEqual([
			'my-stack-test-old000',
			'other-old',
			'stack-test-file.log',
			'stack-test-new000',
			'stack-test-results',
		]);
	},
	TIMEOUT,
);

test(
	'a failing cat in the watchdog does not erase the root of a live run',
	() => {
		const { tmp, probe } = sandbox();
		const r = run(probe, tmp, [], fakeBin({ cat: 'exit 1' }).env);
		expect(r.code, r.err).toBe(0);
		// Such a root is left to the cleanup by age.
		expect(readdirSync(tmp)).toStrictEqual([expect.stringMatching(/^stack-test-/)]);
	},
	TIMEOUT,
);

// Permissions do not stop uid 0: the removal and the read would succeed, and there would be nothing to check.
const root = process.getuid?.() === 0;

test.skipIf(root)(
	'an old root that cannot be removed does not fail the run',
	() => {
		const { tmp, probe } = sandbox();
		const stuck = join(tmp, 'stack-test-lock00');
		const inner = join(stuck, 'in');
		mkdirSync(inner, { recursive: true });
		writeFileSync(join(inner, 'f'), '');
		chmodSync(inner, 0o555);
		aged(stuck, 25);
		try {
			const r = run(probe, tmp);
			expect(r.code, r.err).toBe(0);
		} finally {
			// Otherwise the root of the suite itself stays on disk.
			if (existsSync(inner)) chmodSync(inner, 0o755);
		}
	},
	TIMEOUT,
);

test.skipIf(root)(
	'a TMPDIR without read permission does not fail the run',
	() => {
		const { tmp, probe } = sandbox();
		chmodSync(tmp, 0o333);
		try {
			const r = run(probe, tmp);
			expect(r.code, r.err).toBe(0);
		} finally {
			chmodSync(tmp, 0o755);
		}
		expect(readdirSync(tmp)).toStrictEqual([]);
	},
	TIMEOUT,
);

test('every directory bun test is run from loads the preload', () => {
	const tests = git(ROOT, 'ls-files', '*.test.ts').split('\n').filter(Boolean);
	const packages = tests
		.filter((path) => path.startsWith('packages/'))
		.map((path) => path.split('/').slice(0, 2).join('/'));
	const dirs = [...new Set(['.', ...packages])];
	expect(dirs).toEqual(expect.arrayContaining(['.', 'packages/engine', 'packages/repo-rules']));
	for (const dir of dirs) {
		const file = join(ROOT, dir, 'bunfig.toml');
		const config = (existsSync(file) ? Bun.TOML.parse(readFileSync(file, 'utf8')) : {}) as {
			test?: { preload?: string | string[] };
		};
		// The value is a path or a package name: it is resolved the way bun resolves it from that directory.
		const preload = [config.test?.preload ?? []]
			.flat()
			.map((path) => realpathSync(Bun.resolveSync(path, join(ROOT, dir))));
		expect(preload, dir).toStrictEqual([
			realpathSync(join(ROOT, 'packages/engine/src/testkit-preload.ts')),
		]);
	}
});
