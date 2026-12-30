import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { protoBin } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

const ROOT = join(import.meta.dir, '..');

// On a self-hosted runner ~/.npmrc lives between the jobs of all repositories. The token step
// appended its line there only if it was not there yet, so the line of the same registry from another
// job (sync.yml with ${STACK_REGISTRY_TOKEN}) stayed last: pnpm took it, and the ci of a consumer with
// GT_READ got 401. The step runs in bash as it is, the last check uses the real pnpm.
type Step = { name?: string; run?: string; env?: Record<string, string> };
const steps =
	(
		parseYaml(readFileSync(join(ROOT, '.github', 'actions', 'setup', 'action.yml'), 'utf8')) as {
			runs?: { steps?: Step[] };
		}
	).runs?.steps ?? [];
const tokenStep = steps.find((s) => s.env?.DEFAULT_TOKEN_VAR !== undefined);
const DEFAULT = tokenStep?.env?.DEFAULT_TOKEN_VAR ?? '';

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Job = { home: string; temp: string; githubEnv: string };

/** A fresh job: HOME (with ~/.npmrc if given), RUNNER_TEMP and an empty GITHUB_ENV file. */
function job(homeNpmrc?: string): Job {
	const dir = mkdtempSync(join(tmpdir(), 'setup-npmrc-'));
	dirs.push(dir);
	const home = join(dir, 'home');
	const temp = join(dir, 'temp');
	mkdirSync(home);
	mkdirSync(temp);
	if (homeNpmrc !== undefined) writeFileSync(join(home, '.npmrc'), homeNpmrc);
	const githubEnv = join(dir, 'github_env');
	writeFileSync(githubEnv, '');
	return { home, temp, githubEnv };
}

/** The token step; `env` holds the step inputs and the job environment. */
function runTokenStep(
	j: Job,
	env: Record<string, string>,
): { status: number | null; stdout: string; stderr: string; exported: Record<string, string> } {
	const res = runStep(tokenStep, {
		env: {
			PATH: process.env.PATH ?? '',
			HOME: j.home,
			RUNNER_TEMP: j.temp,
			GITHUB_ENV: j.githubEnv,
			DEFAULT_TOKEN_VAR: DEFAULT,
			REGISTRY: '',
			TOKEN_VAR: '',
			SCOPE: '',
			...env,
		},
	});
	const exported = Object.fromEntries(
		readFileSync(j.githubEnv, 'utf8')
			.split('\n')
			.filter(Boolean)
			.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
	);
	return { status: res.status, stdout: res.stdout, stderr: res.stderr, exported };
}

const lines = (path: string): string[] => readFileSync(path, 'utf8').split('\n').filter(Boolean);

test('the token step is found in action.yml, the default is STACK_REGISTRY_TOKEN', () => {
	expect(tokenStep?.run).toBeString();
	expect(DEFAULT).toBe('STACK_REGISTRY_TOKEN');
});

test('without ~/.npmrc: a job file with one token line, its path in GITHUB_ENV, no ~/.npmrc is created', () => {
	const j = job();
	const r = runTokenStep(j, { REGISTRY: 'npm.pkg.github.com' });
	expect(r.status).toBe(0);
	const own = join(j.temp, 'stack-setup.npmrc');
	expect(r.exported).toStrictEqual({ NPM_CONFIG_USERCONFIG: own });
	expect(lines(own)).toStrictEqual(['//npm.pkg.github.com/:_authToken=${STACK_REGISTRY_TOKEN}']);
	expect(existsSync(join(j.home, '.npmrc'))).toBe(false);
});

test('lines of the same registry that other jobs left in ~/.npmrc drop out of the job file, the rest stays, ~/.npmrc is untouched', () => {
	const shared = [
		'@acme:registry=https://npm.pkg.github.com',
		'//npm.pkg.github.com/:_authToken=${GT_READ}',
		'//registry.example/:_authToken=${OTHER}',
		// Last comes the line of another job, with spaces around `=`: the key is the same.
		'//npm.pkg.github.com/:_authToken = ${STACK_REGISTRY_TOKEN}',
		'',
	].join('\n');
	const j = job(shared);
	// The values of the variables are in the step environment: only the reference ${GT_READ} goes into the job file.
	const r = runTokenStep(j, {
		REGISTRY: 'npm.pkg.github.com',
		TOKEN_VAR: 'GT_READ',
		GT_READ: 'secret-value-gt',
		STACK_REGISTRY_TOKEN: 'secret-value-default',
	});
	expect(r.status).toBe(0);
	expect(readFileSync(r.exported.NPM_CONFIG_USERCONFIG ?? '', 'utf8')).not.toContain(
		'secret-value',
	);
	expect(lines(r.exported.NPM_CONFIG_USERCONFIG ?? '')).toStrictEqual([
		'@acme:registry=https://npm.pkg.github.com',
		'//registry.example/:_authToken=${OTHER}',
		'//npm.pkg.github.com/:_authToken=${GT_READ}',
	]);
	expect(readFileSync(join(j.home, '.npmrc'), 'utf8')).toBe(shared);
});

test('a second call in the same job builds on the job file: the lines of both registries are there', () => {
	const j = job('//a.example/:_authToken=${STALE}\n');
	const first = runTokenStep(j, { REGISTRY: 'a.example', TOKEN_VAR: 'A' });
	expect(first.status).toBe(0);
	const own = first.exported.NPM_CONFIG_USERCONFIG ?? '';
	const second = runTokenStep(j, {
		REGISTRY: 'b.example:4873',
		TOKEN_VAR: 'B',
		NPM_CONFIG_USERCONFIG: own,
	});
	expect(second.status).toBe(0);
	expect(second.exported.NPM_CONFIG_USERCONFIG).toBe(own);
	expect(lines(own)).toStrictEqual([
		'//a.example/:_authToken=${A}',
		'//b.example:4873/:_authToken=${B}',
	]);
});

test.each<[string, Record<string, string>, string]>([
	[
		'registry-token-var without registry',
		{ TOKEN_VAR: 'GT_READ' },
		'registry-token-var needs registry',
	],
	[
		'invalid variable name',
		{ REGISTRY: 'npm.pkg.github.com', TOKEN_VAR: 'GT-READ' },
		'registry-token-var must be the name of an environment variable, got: GT-READ',
	],
	[
		'registry with a scheme',
		{ REGISTRY: 'https://npm.pkg.github.com' },
		'registry must be a host without a scheme and a trailing /, got: https://npm.pkg.github.com',
	],
	['registry-scope without registry', { SCOPE: '@acme' }, 'registry-scope needs registry'],
	[
		'registry-scope is not an npm scope',
		{ REGISTRY: 'npm.pkg.github.com', SCOPE: '@Acme/canon' },
		'registry-scope must be an npm scope such as @acme, got: @Acme/canon',
	],
])('%s is an error, nothing is exported', (_name, env, error) => {
	const r = runTokenStep(job(), env);
	expect({ status: r.status, stdout: r.stdout, exported: r.exported }).toStrictEqual({
		status: 1,
		stdout: `::error::${error}\n`,
		exported: {},
	});
});

test('the token step runs with registry-scope alone too; SCOPE comes from the input', () => {
	expect(tokenStep?.env?.SCOPE).toBe('${{ inputs.registry-scope }}');
	expect((tokenStep as { if?: string }).if).toBe(
		"inputs.registry != '' || inputs.registry-token-var != '' || inputs.registry-scope != ''",
	);
});

test('registry-scope: the job file holds the scope registry and the token line, ~/.npmrc is untouched', () => {
	const j = job();
	const r = runTokenStep(j, { REGISTRY: 'npm.pkg.github.com', SCOPE: '@acme' });
	expect(r.status).toBe(0);
	expect(lines(r.exported.NPM_CONFIG_USERCONFIG ?? '')).toStrictEqual([
		'@acme:registry=https://npm.pkg.github.com/',
		'//npm.pkg.github.com/:_authToken=${STACK_REGISTRY_TOKEN}',
	]);
	expect(existsSync(join(j.home, '.npmrc'))).toBe(false);
});

test('registry-scope: the former line of this scope goes, other scopes stay', () => {
	const shared = [
		'@acme:registry=https://old.example/',
		'@acme.io:registry=https://io.example/',
		'@other:registry=https://old.example/',
		'@acme:registry = https://older.example',
		'',
	].join('\n');
	const j = job(shared);
	const r = runTokenStep(j, { REGISTRY: 'npm.pkg.github.com', SCOPE: '@acme' });
	expect(r.status).toBe(0);
	expect(lines(r.exported.NPM_CONFIG_USERCONFIG ?? '')).toStrictEqual([
		'@acme.io:registry=https://io.example/',
		'@other:registry=https://old.example/',
		'@acme:registry=https://npm.pkg.github.com/',
		'//npm.pkg.github.com/:_authToken=${STACK_REGISTRY_TOKEN}',
	]);
	expect(readFileSync(join(j.home, '.npmrc'), 'utf8')).toBe(shared);
});

test('without RUNNER_TEMP the step fails and names the variable, nothing is exported', () => {
	const r = runTokenStep(job(), { REGISTRY: 'npm.pkg.github.com', RUNNER_TEMP: '' });
	expect(r.status).not.toBe(0);
	expect(r.stderr).toContain('RUNNER_TEMP: RUNNER_TEMP is not set\n');
	expect(r.exported).toStrictEqual({});
});

// The end-to-end test checks the main thing: pnpm reads the job file, not ~/.npmrc. It does not check the filter of
// foreign lines (the line of this job is last in the job file anyway): the exact-line-list test above does that.
test('pnpm sends the token of this job though the last line of the key in ~/.npmrc is a foreign one', async () => {
	const seen: (string | null)[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		fetch(req: Request): Response {
			// Only the paths of the test: a stray `GET /` to a new port gets 404 and is not logged.
			if (!/^[/]@probe/.test(new URL(req.url).pathname)) return new Response(null, { status: 404 });
			seen.push(req.headers.get('authorization'));
			const tarball = new URL('/@probe/pkg/-/pkg-1.0.0.tgz', req.url).href;
			return Response.json({
				name: '@probe/pkg',
				'dist-tags': { latest: '1.0.0' },
				versions: {
					'1.0.0': {
						name: '@probe/pkg',
						version: '1.0.0',
						dist: { tarball, shasum: '0'.repeat(40) },
					},
				},
				time: { '1.0.0': '2020-01-01T00:00:00.000Z' },
			});
		},
	});
	try {
		const host = `127.0.0.1:${server.port}`;
		// As on a runner after sync: the line of this job is already there, a foreign one is appended after it.
		const j = job(`//${host}/:_authToken=\${GOOD}\n//${host}/:_authToken=\${STALE}\n`);
		const r = runTokenStep(j, { REGISTRY: host, TOKEN_VAR: 'GOOD' });
		expect(r.status).toBe(0);
		const project = join(j.temp, 'project');
		mkdirSync(project);
		writeFileSync(join(project, 'package.json'), '{"name":"probe","version":"0.0.0"}\n');
		writeFileSync(join(project, '.npmrc'), `@probe:registry=http://${host}/\n`);
		// On a runner `pnpm` in PATH is the proto shim: in a temporary directory with a foreign HOME it finds no version.
		// The real binary at the repository pin (protoBin also parses the NDJSON of proto in an agent environment).
		const pnpm = Bun.spawn([protoBin('pnpm'), 'view', '@probe/pkg', 'version'], {
			cwd: project,
			env: {
				PATH: process.env.PATH ?? '',
				HOME: j.home,
				NPM_CONFIG_USERCONFIG: r.exported.NPM_CONFIG_USERCONFIG ?? '',
				GOOD: 'good-token',
				STALE: 'stale-token',
			},
			stdout: 'pipe',
			stderr: 'pipe',
		});
		const [code, out, err] = await Promise.all([
			pnpm.exited,
			new Response(pnpm.stdout).text(),
			new Response(pnpm.stderr).text(),
		]);
		expect({ code, out: out.trim(), err: code === 0 ? '' : err }).toStrictEqual({
			code: 0,
			out: '1.0.0',
			err: '',
		});
		expect(seen.length).toBeGreaterThan(0);
		expect(new Set(seen)).toStrictEqual(new Set(['Bearer good-token']));
	} finally {
		await server.stop(true);
	}
}, 30_000);

// bunx does not read the .npmrc of the directory: it takes the scope and token from the job file. The local registry speaks http,
// while the step writes https://: the scheme in the written file is replaced, the rest is as the step wrote it.
test('bunx in a directory without .npmrc installs a scoped package from the job file registry with its token', async () => {
	const j = job();
	const source = join(j.temp, 'source', 'package');
	mkdirSync(source, { recursive: true });
	writeFileSync(
		join(source, 'package.json'),
		'{"name":"@acme/canon","version":"1.0.0","bin":{"acme":"acme.js"}}\n',
	);
	writeFileSync(join(source, 'acme.js'), "#!/usr/bin/env bun\nconsole.log('acme ran');\n", {
		mode: 0o755,
	});
	const tgz = join(j.temp, 'canon.tgz');
	expect(spawnSync('tar', ['-czf', tgz, '-C', join(j.temp, 'source'), 'package']).status).toBe(0);
	const bytes = readFileSync(tgz);
	const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
	const seen: string[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		fetch(req: Request): Response {
			const { pathname } = new URL(req.url);
			// Only the paths of the test: a stray `GET /` to a new port gets 404 and is not logged.
			if (!/^[/](?:@acme|t[/])/.test(pathname)) return new Response(null, { status: 404 });
			seen.push(`${pathname} ${req.headers.get('authorization') ?? '-'}`);
			if (pathname.endsWith('.tgz')) return new Response(bytes);
			const tarball = new URL('/t/canon-1.0.0.tgz', req.url).href;
			return Response.json({
				name: '@acme/canon',
				'dist-tags': { latest: '1.0.0' },
				versions: {
					'1.0.0': {
						name: '@acme/canon',
						version: '1.0.0',
						bin: { acme: 'acme.js' },
						dist: { tarball, integrity },
					},
				},
			});
		},
	});
	try {
		const r = runTokenStep(j, { REGISTRY: `127.0.0.1:${server.port}`, SCOPE: '@acme' });
		expect(r.status).toBe(0);
		const own = r.exported.NPM_CONFIG_USERCONFIG ?? '';
		writeFileSync(own, readFileSync(own, 'utf8').replace('https://', 'http://'));
		const cwd = join(j.temp, 'work');
		const tmp = join(j.temp, 'tmp');
		mkdirSync(cwd);
		mkdirSync(tmp);
		// Own cache and TMPDIR: otherwise bunx would take the package of a past run and not ask the registry.
		const bunx = Bun.spawn([process.execPath, 'x', '@acme/canon@1.0.0'], {
			cwd,
			env: {
				PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}`,
				HOME: j.home,
				TMPDIR: tmp,
				BUN_INSTALL_CACHE_DIR: join(j.temp, 'cache'),
				NPM_CONFIG_USERCONFIG: own,
				STACK_REGISTRY_TOKEN: 'job-token',
			},
			stdout: 'pipe',
			stderr: 'pipe',
		});
		const [code, out, err] = await Promise.all([
			bunx.exited,
			new Response(bunx.stdout).text(),
			new Response(bunx.stderr).text(),
		]);
		expect({ code, out, err: code === 0 ? '' : err }).toStrictEqual({
			code: 0,
			out: 'acme ran\n',
			err: '',
		});
		expect(seen.filter((l) => l.startsWith('/@acme'))).not.toStrictEqual([]);
		expect(seen.filter((l) => !l.endsWith(' Bearer job-token'))).toStrictEqual([]);
	} finally {
		await server.stop(true);
	}
}, 30_000);
