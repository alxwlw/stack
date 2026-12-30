import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { canonFor, readCanonSource } from './canon.ts';
import { checkRepo } from './check.ts';
import { readStackConfig } from './config.ts';
import { checkOutput } from './output.ts';
import { BARE, fakeBin, gitRepo, isolateGitConfig, repoDir, spawnIn } from './testkit.ts';
import { ACME_CANON, ACME_ENTRY, runAcme } from './testkit-acme.ts';
import { ACME_SETTINGS } from './testkit-sources.ts';

test('entry: argv reaches the command function, the code returns, channels do not cross, on a stand-in canon', () => {
	const dir = repoDir(BARE);
	const usage = runAcme(['sync', '--bogus', '--repo', dir], dir);
	expect({ code: usage.code, out: usage.out }).toStrictEqual({ code: 2, out: '' });
	expect(usage.err).toStartWith("Unknown option '--bogus'");
	expect(usage.err).not.toContain('cli.mjs');
}, 60_000);

// Fake binaries on PATH: the process and gh adapters are checked by the real cli.mjs without network.
const TOKEN_ENV = { GH_TOKEN: 'secret-token', STACK_APP_SLUG: 'acme-bot' };

const WEB_REPO_NO_PKG = { '.acme.jsonc': '{ "profile": "web" }' };
const WEB_REPO = { ...BARE, '.acme.jsonc': '{ "profile": "web" }' };

describe('sync-pr through the real cli', () => {
	let restore: () => void;
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => restore());

	test('process output is inherited, GH_TOKEN does not reach it, step messages go to stderr', async () => {
		const bin = fakeBin({ proto: 'echo "token=${GH_TOKEN-unset}"; exit 1' });
		const dir = repoDir(WEB_REPO);
		const r = runAcme(['sync-pr', '--no-install', '--repo', dir], dir, {
			...TOKEN_ENV,
			...bin.env,
		});
		expect(r.code).toBe(1);
		expect(r.out).toContain('token=unset');
		expect(r.out).not.toContain('secret-token');
		expect(r.out).not.toContain('exited with 1');
		expect(r.err).toContain('`proto install` exited with 1');
	});

	test('gh runs in the --repo directory, --base reaches gh pr create, out and err are separate', async () => {
		const { dir } = gitRepo(WEB_REPO_NO_PKG);
		const log = join(mkdtempSync(join(tmpdir(), 'stack-log-')), 'gh.log');
		const bin = fakeBin({
			gh: `case "$1 $2" in
"api /users/acme-bot[bot]") echo 42;;
"pr list") echo "[]";;
"pr create") echo "$PWD|$*" >> ${log}; cat >/dev/null; echo https://github.com/acme/app/pull/8;;
*) echo "unexpected $*" >&2; exit 9;;
esac`,
		});
		const elsewhere = mkdtempSync(join(tmpdir(), 'stack-cwd-'));
		const proc = Bun.spawn(['bun', ACME_ENTRY, 'sync-pr', '--base', 'staging', '--repo', dir], {
			cwd: elsewhere,
			stdout: 'pipe',
			stderr: 'pipe',
			env: { ...process.env, ...TOKEN_ENV, ...bin.env },
		});
		const [out, err] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		expect({ code: await proc.exited, err }).toEqual({ code: 0, err: '' });
		expect(out).toContain('opened PR https://github.com/acme/app/pull/8');
		const [cwd, args] = readFileSync(log, 'utf8').trim().split('|');
		expect(realpathSync(cwd ?? '')).toBe(realpathSync(dir));
		expect(args).toContain('--base staging');
	});

	test('empty --base= (a consumer without STACK_SYNC_BASE): gh pr create takes the base from gh repo view', async () => {
		const { dir } = gitRepo(WEB_REPO_NO_PKG);
		const log = join(mkdtempSync(join(tmpdir(), 'stack-log-')), 'gh.log');
		const bin = fakeBin({
			gh: `case "$1 $2" in
"api /users/acme-bot[bot]") echo 42;;
"repo view") echo main;;
"pr list") echo "[]";;
"pr create") echo "$*" >> ${log}; cat >/dev/null; echo https://github.com/acme/app/pull/9;;
*) echo "unexpected $*" >&2; exit 9;;
esac`,
		});
		const proc = Bun.spawn(
			['bun', ACME_ENTRY, 'sync-pr', '--base=', '--no-install', '--repo', dir],
			{
				stdout: 'pipe',
				stderr: 'pipe',
				env: { ...process.env, ...TOKEN_ENV, ...bin.env },
			},
		);
		const [out, err] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		expect({ code: await proc.exited, err }).toEqual({ code: 0, err: '' });
		expect(out).toContain('opened PR https://github.com/acme/app/pull/9');
		const args = readFileSync(log, 'utf8').trim();
		expect(args).toContain('pr create');
		expect(args).toContain('--base main');
	});
});

test('check output over 128 KiB reaches the pipe whole with code 1', async () => {
	const exceptions = Array.from({ length: 2000 }, (_, i) => ({
		file: `nope-${i}.txt`,
		reason: 'r'.repeat(80),
	}));
	const dir = repoDir({ ...BARE, '.acme.jsonc': JSON.stringify({ profile: 'web', exceptions }) });
	const cfg = readStackConfig(dir, ACME_SETTINGS);
	const expected = checkOutput(
		checkRepo(dir, canonFor(readCanonSource(ACME_CANON), cfg), cfg.exceptions),
		ACME_SETTINGS.command,
	);
	expect(expected.code).toBe(1);
	const bytes = expected.lines
		.filter((l) => l.stream === 'err')
		.reduce((n, l) => n + Buffer.byteLength(l.text) + 1, 0);
	expect(bytes).toBeGreaterThan(200_000);
	const rc = join(mkdtempSync(join(tmpdir(), 'stack-rc-')), 'rc');
	// Read through a shell pipe: Response().text() drains the pipe too fast and misses the truncation.
	// No --repo: the repository root comes from the process cwd, which spawnIn sets.
	const piped = await spawnIn(
		['sh', '-c', '{ bun "$0" check 2>&1 >/dev/null; echo $? >"$1"; } | wc -c', ACME_ENTRY, rc],
		dir,
	);
	expect(Number(piped.out.trim())).toBe(bytes);
	expect(readFileSync(rc, 'utf8').trim()).toBe('1');
}, 60_000);

const RR_BIN = join(import.meta.dir, '../../repo-rules/src/cli.mjs');

describe('stack repo-rules', () => {
	let restore: () => void;
	let clean: string;
	let dirty: string;
	let plain: string;
	beforeAll(() => {
		restore = isolateGitConfig();
		clean = gitRepo({ 'a.ts': 'export const a = 1;\n' }).dir;
		dirty = gitRepo({ 'a.test.ts': "test.only('x', () => {});\n" }).dir;
		plain = repoDir({});
	});
	afterAll(() => restore());

	test('stack repo-rules baseline --init creates a baseline with no package in the manifests', async () => {
		// Its own repository: baseline would make the shared dirty one clean for the other tests.
		const { dir } = gitRepo({ 'a.test.ts': "test.only('x', () => {});\n" });
		const r = await spawnIn(['bun', ACME_ENTRY, 'repo-rules', 'baseline', '--init'], dir);
		expect(r.code).toBe(0);
		expect(r.out).toContain('repo-rules baseline: wrote .repo-rules-baseline.json (');
		expect(existsSync(join(dir, '.repo-rules-baseline.json'))).toBe(true);
		expect(existsSync(join(dir, 'package.json'))).toBe(false);
	});

	// Each row: arguments and directory. Output and code of the pass-through equal those of the binary.
	const SAME: [string, () => { args: string[]; cwd: string }][] = [
		['--version', () => ({ args: ['--version'], cwd: clean })],
		['--help', () => ({ args: ['--help'], cwd: clean })],
		['check, clean', () => ({ args: ['check'], cwd: clean })],
		['check, violation', () => ({ args: ['check'], cwd: dirty })],
		['check --json', () => ({ args: ['check', '--json'], cwd: dirty })],
		['-C from another directory', () => ({ args: ['-C', dirty, 'check'], cwd: plain })],
		['diff --base', () => ({ args: ['diff', '--base', 'HEAD', '--json'], cwd: clean })],
		['no command', () => ({ args: [], cwd: clean })],
		['unknown command', () => ({ args: ['nope'], cwd: clean })],
		['stack flag --repo', () => ({ args: ['--repo', clean, 'check'], cwd: clean })],
		['outside git', () => ({ args: ['check'], cwd: plain })],
	];
	test.each(SAME)('stack repo-rules behaves as the binary: %s', async (_name, make) => {
		const { args, cwd } = make();
		const viaStack = await spawnIn(['bun', ACME_ENTRY, 'repo-rules', ...args], cwd);
		const viaBin = await spawnIn(['node', RR_BIN, ...args], cwd);
		expect(viaStack).toStrictEqual(viaBin);
	});

	test('large pass-through output arrives whole (the pipe is not cut at exit)', async () => {
		const files: Record<string, string> = {};
		for (let i = 0; i < 3000; i++) files[`f${i}.test.ts`] = `test.only('x${i}', () => {});\n`;
		const { dir } = gitRepo(files);
		// Read through a shell pipe: Response().text() drains the pipe too fast and misses the truncation.
		const bytes = async (cmd: string) =>
			(await spawnIn(['sh', '-c', `${cmd} | wc -c`, ACME_ENTRY, RR_BIN], dir)).out.trim();
		const viaBin = await bytes('node "$1" check --json');
		expect(Number(viaBin)).toBeGreaterThan(300_000);
		expect(await bytes('bun "$0" repo-rules check --json')).toBe(viaBin);
	}, 60_000);

	test('broken stdout: the pass-through behaves as the binary, a repo-rules: line and code 2', async () => {
		// /dev/full: the write fails with ENOSPC; exit code and stderr are compared with the binary.
		const via = (cmd: string) =>
			spawnIn(['sh', '-c', `${cmd} >/dev/full; echo "rc=$?"`, ACME_ENTRY, RR_BIN], clean);
		const viaBin = await via('node "$1" check --json');
		expect(viaBin.out).toBe('rc=2\n');
		expect(viaBin.err).toStartWith('repo-rules: ENOSPC');
		expect(await via('bun "$0" repo-rules check --json')).toStrictEqual(viaBin);
	});

	test('pass-through codes: clean 0, violation 1, outside git 2', async () => {
		expect((await spawnIn(['bun', ACME_ENTRY, 'repo-rules', 'check'], clean)).code).toBe(0);
		expect((await spawnIn(['bun', ACME_ENTRY, 'repo-rules', 'check'], dirty)).code).toBe(1);
		const outside = await spawnIn(['bun', ACME_ENTRY, 'repo-rules', 'check'], plain);
		expect(outside.code).toBe(2);
		expect(outside.err).toStartWith('repo-rules: git rev-parse failed');
	});
	test('repo-rules not as the first argument: code 2 with a hint', async () => {
		const r = await spawnIn(['bun', ACME_ENTRY, '--repo', clean, 'repo-rules', 'check'], clean);
		expect(r.code).toBe(2);
		expect(r.err).toContain('must come first: acme repo-rules [-C <dir>] <command>');
		expect(r.err).not.toContain('unknown command');
	});
});
