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

// На self-hosted раннере ~/.npmrc живёт между джобами всех репозиториев. Шаг токена
// дописывал туда свою строку, только если её там ещё не было, — и строка того же реестра от другого
// джоба (sync.yml с ${STACK_REGISTRY_TOKEN}) оставалась последней: pnpm брал её, ci потребителя с
// GT_READ получал 401. Шаг гоняется в bash как есть, последняя проверка — настоящим pnpm.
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

/** Свежий джоб: HOME (с ~/.npmrc, если он задан), RUNNER_TEMP и пустой файл GITHUB_ENV. */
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

/** Шаг токена; `env` — входы шага и окружение джоба. */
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

test('шаг токена найден в action.yml, умолчание — STACK_REGISTRY_TOKEN', () => {
	expect(tokenStep?.run).toBeString();
	expect(DEFAULT).toBe('STACK_REGISTRY_TOKEN');
});

test('без ~/.npmrc: файл джоба с одной строкой токена, путь в GITHUB_ENV, ~/.npmrc не создан', () => {
	const j = job();
	const r = runTokenStep(j, { REGISTRY: 'npm.pkg.github.com' });
	expect(r.status).toBe(0);
	const own = join(j.temp, 'stack-setup.npmrc');
	expect(r.exported).toStrictEqual({ NPM_CONFIG_USERCONFIG: own });
	expect(lines(own)).toStrictEqual(['//npm.pkg.github.com/:_authToken=${STACK_REGISTRY_TOKEN}']);
	expect(existsSync(join(j.home, '.npmrc'))).toBe(false);
});

test('строки того же реестра в ~/.npmrc от других джобов уходят из файла джоба, прочее остаётся, ~/.npmrc не тронут', () => {
	const shared = [
		'@acme:registry=https://npm.pkg.github.com',
		'//npm.pkg.github.com/:_authToken=${GT_READ}',
		'//registry.example/:_authToken=${OTHER}',
		// Последней — строка другого джоба, с пробелами вокруг `=`: ключ тот же.
		'//npm.pkg.github.com/:_authToken = ${STACK_REGISTRY_TOKEN}',
		'',
	].join('\n');
	const j = job(shared);
	// Значения переменных в окружении шага: в файл джоба уходит только ссылка ${GT_READ}.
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

test('второй вызов в том же джобе берёт за основу файл джоба: строки обоих реестров на месте', () => {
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
		'registry-token-var без registry',
		{ TOKEN_VAR: 'GT_READ' },
		'registry-token-var needs registry',
	],
	[
		'неверное имя переменной',
		{ REGISTRY: 'npm.pkg.github.com', TOKEN_VAR: 'GT-READ' },
		'registry-token-var must be the name of an environment variable, got: GT-READ',
	],
	[
		'registry со схемой',
		{ REGISTRY: 'https://npm.pkg.github.com' },
		'registry must be a host without a scheme and a trailing /, got: https://npm.pkg.github.com',
	],
	['registry-scope без registry', { SCOPE: '@acme' }, 'registry-scope needs registry'],
	[
		'registry-scope не область npm',
		{ REGISTRY: 'npm.pkg.github.com', SCOPE: '@Acme/canon' },
		'registry-scope must be an npm scope such as @acme, got: @Acme/canon',
	],
])('%s — ошибка, ничего не экспортировано', (_name, env, error) => {
	const r = runTokenStep(job(), env);
	expect({ status: r.status, stdout: r.stdout, exported: r.exported }).toStrictEqual({
		status: 1,
		stdout: `::error::${error}\n`,
		exported: {},
	});
});

test('шаг токена идёт и при одном registry-scope; SCOPE берётся из входа', () => {
	expect(tokenStep?.env?.SCOPE).toBe('${{ inputs.registry-scope }}');
	expect((tokenStep as { if?: string }).if).toBe(
		"inputs.registry != '' || inputs.registry-token-var != '' || inputs.registry-scope != ''",
	);
});

test('registry-scope: в файле джоба реестр области и строка токена, ~/.npmrc не тронут', () => {
	const j = job();
	const r = runTokenStep(j, { REGISTRY: 'npm.pkg.github.com', SCOPE: '@acme' });
	expect(r.status).toBe(0);
	expect(lines(r.exported.NPM_CONFIG_USERCONFIG ?? '')).toStrictEqual([
		'@acme:registry=https://npm.pkg.github.com/',
		'//npm.pkg.github.com/:_authToken=${STACK_REGISTRY_TOKEN}',
	]);
	expect(existsSync(join(j.home, '.npmrc'))).toBe(false);
});

test('registry-scope: прежняя строка этой области уходит, чужие области остаются', () => {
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

test('без RUNNER_TEMP шаг падает и называет переменную, ничего не экспортировано', () => {
	const r = runTokenStep(job(), { REGISTRY: 'npm.pkg.github.com', RUNNER_TEMP: '' });
	expect(r.status).not.toBe(0);
	expect(r.stderr).toContain('RUNNER_TEMP: RUNNER_TEMP is not set\n');
	expect(r.exported).toStrictEqual({});
});

// Сквозной тест держит главное — pnpm читает файл джоба, а не ~/.npmrc. Фильтр чужих строк он не
// держит (своя строка в файле джоба и так последняя): это делает тест точного списка строк выше.
test('pnpm шлёт токен этого джоба, хотя последняя строка ключа в ~/.npmrc — чужая', async () => {
	const seen: (string | null)[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		fetch(req: Request): Response {
			// Только пути теста: посторонний `GET /` на новый порт получает 404 и в журнал не идёт.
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
		// Как на раннере после sync: своя строка уже есть, чужая дописана после неё.
		const j = job(`//${host}/:_authToken=\${GOOD}\n//${host}/:_authToken=\${STALE}\n`);
		const r = runTokenStep(j, { REGISTRY: host, TOKEN_VAR: 'GOOD' });
		expect(r.status).toBe(0);
		const project = join(j.temp, 'project');
		mkdirSync(project);
		writeFileSync(join(project, 'package.json'), '{"name":"probe","version":"0.0.0"}\n');
		writeFileSync(join(project, '.npmrc'), `@probe:registry=http://${host}/\n`);
		// На раннере `pnpm` в PATH — шим proto: во временном каталоге с чужим HOME он не находит версию.
		// Настоящий бинарник по пину репозитория (protoBin разбирает и NDJSON proto в окружении агента).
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

// bunx не читает .npmrc каталога: область и токен он берёт из файла джоба. Локальный реестр говорит по http, а шаг
// пишет https://: схема в записанном файле заменяется, остальное — как написал шаг.
test('bunx в каталоге без .npmrc ставит пакет области из реестра файла джоба с его токеном', async () => {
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
			// Только пути теста: посторонний `GET /` на новый порт получает 404 и в журнал не идёт.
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
		// Кэш и TMPDIR свои: иначе bunx взял бы пакет прошлого прогона и реестр не спросил.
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
