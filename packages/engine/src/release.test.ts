// Релиз репозитория канона на временных деревьях; команда — входом stack-engine.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import {
	publishAll,
	type Publisher,
	publishOrder,
	type ReleasePackage,
	releasePackages,
	stripTagPrefix,
	waitPublished,
} from './release.ts';
import { ROOT } from './testkit.ts';

const SRC = join(ROOT, 'packages', 'engine', 'src');
const BIN = join(SRC, 'author-bin.mjs');

test('stripTagPrefix: срезает префикс v тега перед сравнением с semver', () => {
	expect(stripTagPrefix('v1.2.3')).toBe('1.2.3');
	expect(stripTagPrefix('1.2.3')).toBe('1.2.3');
});

test('stripTagPrefix: плавающий major-тег и мусор — ошибка, а не молчаливая рассылка', () => {
	expect(() => stripTagPrefix('v1')).toThrow();
	expect(() => stripTagPrefix('main')).toThrow();
});

// Ожидание строится из того, что тест сам положил во временное дерево: новый пакет в
// настоящем packages/ не должен красить эти тесты.
function packagesTree(manifests: string[]): string {
	const root = mkdtempSync(join(tmpdir(), 'stack-dirs-'));
	for (const name of manifests) {
		mkdirSync(join(root, 'packages', name), { recursive: true });
		writeFileSync(join(root, 'packages', name, 'package.json'), '{}');
	}
	return root;
}

test('releasePackages: каталоги с package.json по алфавиту, private — published: false', () => {
	const root = packagesTree(['zeta', 'alpha', 'mid']);
	writeFileSync(
		join(root, 'packages', 'alpha', 'package.json'),
		JSON.stringify({ name: '@x/alpha', version: '1.0.0' }),
	);
	writeFileSync(
		join(root, 'packages', 'mid', 'package.json'),
		JSON.stringify({ name: '@x/mid', version: '2.0.0', private: true }),
	);
	writeFileSync(
		join(root, 'packages', 'zeta', 'package.json'),
		JSON.stringify({ name: '@x/zeta', version: '3.0.0', private: false }),
	);
	expect(releasePackages(root)).toEqual([
		{ dir: 'alpha', name: '@x/alpha', version: '1.0.0', published: true, needs: [] },
		{ dir: 'mid', name: '@x/mid', version: '2.0.0', published: false, needs: [] },
		{ dir: 'zeta', name: '@x/zeta', version: '3.0.0', published: true, needs: [] },
	]);
});

test('releasePackages: пропускает каталог без package.json и файл в packages/', () => {
	const root = packagesTree(['alpha']);
	mkdirSync(join(root, 'packages', 'no-manifest'));
	writeFileSync(join(root, 'packages', 'stray-file'), '');
	expect(releasePackages(root).map((p) => p.dir)).toEqual(['alpha']);
});

const pkg = (dir: string, over: Partial<ReleasePackage> = {}): ReleasePackage => ({
	dir,
	name: `@x/${dir}`,
	version: '1.0.0',
	published: true,
	needs: [],
	...over,
});

test('releasePackages: needs — имена из dependencies, peer и optional, без devDependencies', () => {
	const root = packagesTree(['a']);
	writeFileSync(
		join(root, 'packages', 'a', 'package.json'),
		JSON.stringify({
			name: '@x/a',
			version: '1.0.0',
			dependencies: { '@x/dep': '1.0.0' },
			devDependencies: { '@x/dev': '1.0.0' },
			peerDependencies: { '@x/peer': '1.0.0' },
			optionalDependencies: { '@x/optional': '1.0.0' },
		}),
	);
	expect(releasePackages(root).map((p) => p.needs)).toStrictEqual([
		['@x/dep', '@x/peer', '@x/optional'],
	]);
});

describe('publishOrder', () => {
	const needs = (dir: string, ...on: string[]) => pkg(dir, { needs: on.map((d) => `@x/${d}`) });
	const order = (...pkgs: ReleasePackage[]) => publishOrder(pkgs).map((p) => p.dir);

	test('пакет идёт после своих зависимостей из репозитория, и через посредника тоже', () => {
		expect(order(needs('a', 'b'), needs('b', 'c'), needs('c'))).toStrictEqual(['c', 'b', 'a']);
	});

	test('независимые пакеты остаются в алфавитном порядке каталогов', () => {
		expect(order(needs('a', 'c'), needs('b'), needs('c'), needs('d'))).toStrictEqual([
			'b',
			'c',
			'a',
			'd',
		]);
	});

	test('зависимости не из репозитория порядок не меняют', () => {
		expect(order(needs('a', 'outside'), needs('b'))).toStrictEqual(['a', 'b']);
	});

	test('цикл: каждый пакет ровно один раз, в алфавитном порядке', () => {
		expect(order(needs('a', 'b'), needs('b', 'a'), needs('c'))).toStrictEqual(['a', 'b', 'c']);
	});

	test('зависящий от цикла выходит после него', () => {
		expect(order(needs('a', 'b'), needs('b', 'c'), needs('c', 'b'))).toStrictEqual(['b', 'c', 'a']);
	});

	test('то, от чего зависит цикл, выходит раньше него', () => {
		expect(order(needs('a', 'b', 'd'), needs('b', 'a'), needs('d'))).toStrictEqual(['d', 'a', 'b']);
	});

	test('зависимость через private пакет учитывается', () => {
		const through = pkg('m', { published: false, needs: ['@x/z'] });
		expect(order(needs('a', 'm'), through, needs('z'))).toStrictEqual(['z', 'm', 'a']);
	});
});

/**
 * Фейковый реестр: `has` читает `present` («опубликовано» — версия в packument) и `hasFails`,
 * `served` — отдельное множество `served` («tarball отдаётся», состояние `'served'`, иначе `'unlisted'`) и `visibleAfter` — сколько опросов пакет «не виден».
 */
function fakeRegistry(
	opts: {
		present?: string[];
		hasFails?: string;
		served?: string[];
		visibleAfter?: Record<string, number>;
	} = {},
) {
	const present = new Set(opts.present ?? []);
	const served = new Set(opts.served ?? []);
	const calls: string[] = [];
	const polls = new Map<string, number>();
	const registry: Publisher = {
		has(name, version) {
			calls.push(`has ${name}@${version}`);
			if (name === opts.hasFails)
				return Promise.reject(new Error(`${name}: the registry answered 500`));
			return Promise.resolve(present.has(`${name}@${version}`));
		},
		served(name, version) {
			calls.push(`served ${name}@${version}`);
			const n = (polls.get(name) ?? 0) + 1;
			polls.set(name, n);
			const after = opts.visibleAfter?.[name];
			return Promise.resolve(
				served.has(`${name}@${version}`) || (after !== undefined && n >= after)
					? 'served'
					: 'unlisted',
			);
		},
		publish({ dir }) {
			calls.push(`publish ${dir}`);
			return Promise.resolve();
		},
	};
	return { registry, calls };
}

describe('publishAll', () => {
	test('публикует только невыложенные и только published, по порядку', async () => {
		const { registry, calls } = fakeRegistry({ present: ['@x/b@1.0.0'] });
		const res = await publishAll(
			[pkg('a'), pkg('b'), pkg('priv', { published: false }), pkg('c')],
			registry,
		);
		expect(res).toEqual({ published: ['@x/a', '@x/c'], skipped: ['@x/b'] });
		expect(calls).toEqual([
			'has @x/a@1.0.0',
			'publish a',
			'has @x/b@1.0.0',
			'has @x/c@1.0.0',
			'publish c',
		]);
	});

	test('publishAll: версия в packument, tarball ещё не отдаётся — пропуск без publish', async () => {
		const { registry, calls } = fakeRegistry({ present: ['@x/a@1.0.0'], served: [] });
		const res = await publishAll([pkg('a')], registry);
		expect(res).toEqual({ published: [], skipped: ['@x/a'] });
		expect(calls).toEqual(['has @x/a@1.0.0']);
	});

	test('зависимость уходит в реестр раньше зависящего пакета', async () => {
		const { registry, calls } = fakeRegistry();
		const res = await publishAll([pkg('a', { needs: ['@x/b'] }), pkg('b')], registry);
		expect(res).toStrictEqual({ published: ['@x/b', '@x/a'], skipped: [] });
		expect(calls).toStrictEqual(['has @x/b@1.0.0', 'publish b', 'has @x/a@1.0.0', 'publish a']);
	});

	test('зависимость через private пакет уходит раньше, сам private не публикуется', async () => {
		const { registry } = fakeRegistry();
		const res = await publishAll(
			[pkg('a', { needs: ['@x/m'] }), pkg('m', { published: false, needs: ['@x/z'] }), pkg('z')],
			registry,
		);
		expect(res).toStrictEqual({ published: ['@x/z', '@x/a'], skipped: [] });
	});

	test('публикация зависимости упала — зависящий пакет в реестр не уходит', async () => {
		const { registry, calls } = fakeRegistry();
		const failing: Publisher = { ...registry, publish: () => Promise.reject(new Error('npm')) };
		await expect(publishAll([pkg('a', { needs: ['@x/b'] }), pkg('b')], failing)).rejects.toThrow(
			'npm',
		);
		expect(calls).toStrictEqual(['has @x/b@1.0.0']);
	});

	test('has бросает — publish не зовётся, ошибка с именем пакета', async () => {
		const { registry, calls } = fakeRegistry({ hasFails: '@x/a' });
		await expect(publishAll([pkg('a'), pkg('b')], registry)).rejects.toThrow('@x/a');
		expect(calls).toEqual(['has @x/a@1.0.0']);
	});
});

describe('waitPublished', () => {
	test('waitPublished: непубликуемый пакет не опрашивается, публикуемый — с версией релиза', async () => {
		const { registry, calls } = fakeRegistry({ served: ['@x/a@1.2.3'] });
		await waitPublished(
			[pkg('a', { version: '0.0.1' }), pkg('priv', { published: false })],
			'1.2.3',
			registry,
			{ attempts: 1, intervalMs: 0 },
		);
		expect(calls).toEqual(['served @x/a@1.2.3']);
	});

	test('waitPublished: has true, served появляется на второй попытке — ждёт served', async () => {
		const { registry, calls } = fakeRegistry({
			present: ['@x/a@1.0.0'],
			visibleAfter: { '@x/a': 2 },
		});
		await waitPublished([pkg('a')], '1.0.0', registry, {
			attempts: 3,
			intervalMs: 0,
			sleep: () => Promise.resolve(),
		});
		expect(calls).toEqual(['served @x/a@1.0.0', 'served @x/a@1.0.0']);
	});
});

describe('CLI', () => {
	const run = (...args: string[]) =>
		Bun.spawnSync(['bun', BIN, ...args], { cwd: packagesTree([]) });

	test('подкоманда без аргумента и неизвестная подкоманда — код 2', () => {
		expect(run('version').exitCode).toBe(2);
		expect(run('check-tag').exitCode).toBe(2);
		expect(run('bump', '1.2.3').exitCode).toBe(2);
	});

	test('version не по semver — код 1 и сообщение', () => {
		const r = run('version', 'v1.2');
		expect(r.exitCode).toBe(1);
		expect(r.stderr.toString()).toContain('version is not semver: "v1.2"');
	});

	test('без аргументов — usage и код 2', () => {
		const r = run();
		expect(r.exitCode).toBe(2);
		expect(r.stderr.toString()).toContain('Usage: stack-engine <command>');
	});

	const noNpmEnv = (): Record<string, string | undefined> => {
		const env = { ...process.env };
		delete env.NPM;
		return env;
	};

	test('publish без NPM — код 2', () => {
		const r = Bun.spawnSync(['bun', BIN, 'publish'], {
			cwd: packagesTree([]),
			env: noNpmEnv(),
		});
		expect(r.exitCode).toBe(2);
		expect(r.stderr.toString()).toContain('NPM');
	});

	test('publish при расходящихся версиях пакетов — код 1, реестр не трогается', () => {
		const root = packagesTree(['a', 'b']);
		writeFileSync(join(root, 'packages/a/package.json'), '{"name":"@x/a","version":"1.0.0"}');
		writeFileSync(join(root, 'packages/b/package.json'), '{"name":"@x/b","version":"1.0.1"}');
		const r = Bun.spawnSync(['bun', BIN, 'publish'], {
			cwd: root,
			env: { ...noNpmEnv(), NPM: '/nowhere/npm-cli.js' },
		});
		expect(r.exitCode).toBe(1);
		expect(r.stderr.toString()).toContain('package versions differ: a=1.0.0, b=1.0.1');
	});

	// publish целиком: фейковый npm пишет argv и cwd в журнал, preload подменяет fetch фейковым реестром.
	function publishRun(
		npmExit: number,
		headStatus = 200,
		env: Record<string, string> = {},
	): {
		code: number | null;
		calls: { argv: string[]; cwd: string }[];
		heads: string[];
		out: string;
		err: string;
	} {
		const root = packagesTree(['a', 'b', 'c', 'd']);
		const man = (dir: string, version: string, extra = ''): void =>
			writeFileSync(
				join(root, 'packages', dir, 'package.json'),
				`{"name":"@x/${dir}","version":"${version}"${extra}}`,
			);
		man('a', '1.0.0');
		man('b', '1.0.0');
		man('c', '9.9.9', ',"private":true');
		man('d', '1.0.0');
		const log = join(root, 'calls.jsonl');
		const heads = join(root, 'heads.log');
		writeFileSync(
			join(root, 'fake-npm.js'),
			`require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + '\\n');\nprocess.exit(${npmExit});\n`,
		);
		// b уже в реестре; остальные видны после того, как фейковый npm был вызван в их каталоге. HEAD на tarball отдаёт headStatus;
		// при отказе паузы между попытками не ждут.
		writeFileSync(
			join(root, 'preload.js'),
			`const fs = require('node:fs');
${headStatus === 200 ? '' : 'globalThis.setTimeout = (fn) => setImmediate(fn);'}
globalThis.fetch = async (url, init) => {
	if (init?.method === 'HEAD') {
		fs.appendFileSync(${JSON.stringify(heads)}, String(url) + '\\n');
		return new Response(null, { status: ${headStatus} });
	}
	const dir = decodeURIComponent(String(url).split('/').pop()).replace('@x/', '');
	const calls = fs.existsSync(${JSON.stringify(log)}) ? fs.readFileSync(${JSON.stringify(log)}, 'utf8') : '';
	const seen = dir === 'b' || calls.split('\\n').some((l) => l && JSON.parse(l).cwd.endsWith('/packages/' + dir));
	return new Response(JSON.stringify({ versions: seen ? { '1.0.0': { dist: { tarball: 'https://registry.npmjs.org/@x/' + dir + '/-/' + dir + '-1.0.0.tgz' } } } : {} }), { status: 200 });
};
`,
		);
		const r = Bun.spawnSync(['bun', '--preload', join(root, 'preload.js'), BIN, 'publish'], {
			cwd: root,
			env: { ...noNpmEnv(), NPM: join(root, 'fake-npm.js'), ...env },
		});
		const text = existsSync(log) ? readFileSync(log, 'utf8') : '';
		const calls = text
			.split('\n')
			.filter(Boolean)
			.map((l) => JSON.parse(l) as { argv: string[]; cwd: string });
		const headLines = existsSync(heads)
			? readFileSync(heads, 'utf8').split('\n').filter(Boolean)
			: [];
		return {
			code: r.exitCode,
			calls,
			heads: headLines,
			out: r.stdout.toString(),
			err: r.stderr.toString(),
		};
	}

	test('publish спрашивает реестр из npmrc джобы', () => {
		const dir = mkdtempSync(join(tmpdir(), 'release-npmrc-'));
		const npmrc = join(dir, 'npmrc');
		writeFileSync(npmrc, '@x:registry=https://mirror.example/\n');
		// Фейковый fetch отвечает любому реестру: HEAD уходит на dist.tarball из его ответа, а адрес packument виден в ошибке.
		writeFileSync(
			join(dir, 'spy.js'),
			`const fs = require('node:fs');
globalThis.fetch = async (url) => {
	fs.appendFileSync(${JSON.stringify(join(dir, 'urls'))}, String(url) + '\\n');
	return new Response(null, { status: 500 });
};
`,
		);
		const root = packagesTree(['a']);
		writeFileSync(join(root, 'packages', 'a', 'package.json'), '{"name":"@x/a","version":"1.0.0"}');
		const r = Bun.spawnSync(['bun', '--preload', join(dir, 'spy.js'), BIN, 'publish'], {
			cwd: root,
			env: { ...noNpmEnv(), NPM: 'unused', NPM_CONFIG_USERCONFIG: npmrc },
		});
		expect(r.exitCode).not.toBe(0);
		expect(readFileSync(join(dir, 'urls'), 'utf8')).toBe('https://mirror.example/@x%2fa\n');
		rmSync(dir, { recursive: true, force: true });
	});

	test('publish: зовёт npm publish с флагами по порядку, пропускает выложенные и private, код 0', () => {
		const { code, calls, heads, out } = publishRun(0);
		expect(code).toBe(0);
		// Ожидание публикации идёт через served: HEAD на tarball каждого неприватного пакета (а не только packument).
		expect(heads).toStrictEqual(
			['a', 'b', 'd'].map((d) => `https://registry.npmjs.org/@x/${d}/-/${d}-1.0.0.tgz`),
		);
		expect(out).toContain('@x/b@1.0.0 is already in the registry');
		expect(out).toContain('@x/a@1.0.0 is in the registry');
		expect(calls.map((c) => c.argv)).toEqual([
			['publish', '--provenance', '--access', 'public'],
			['publish', '--provenance', '--access', 'public'],
		]);
		expect(calls.map((c) => c.cwd.split('/').slice(-2).join('/'))).toEqual([
			'packages/a',
			'packages/d',
		]);
	});

	test('publish: npm вышел с ненулевым кодом — код 1', () => {
		expect(publishRun(3).code).toBe(1);
	});

	test('publish: tarball так и не отдаётся — код 1, пакет и причина названы', () => {
		const { code, err } = publishRun(0, 404);
		expect(code).toBe(1);
		expect(err).toContain('after 60 attempts');
		expect(err).toContain('@x/a@1.0.0 (in the packument, but the tarball is not served)');
	});
});

// Обход статических импортов от входа stack-engine: import() не обходится, кроме author-main.ts.
function staticGraph(entry: string): { files: string[]; outside: string[] } {
	const files = [entry];
	const outside: string[] = [];
	for (const file of files) {
		const imports = new Bun.Transpiler({ loader: file.endsWith('.mjs') ? 'js' : 'ts' }).scanImports(
			readFileSync(join(SRC, file), 'utf8').replace(/^#!.*\n/, ''),
		);
		for (const { path, kind } of imports) {
			if (kind === 'dynamic-import' && path !== './author-main.ts') continue;
			if (path.startsWith('node:')) continue;
			if (!path.startsWith('./')) outside.push(`${file}: ${path}`);
			else if (!files.includes(path.slice(2))) files.push(path.slice(2));
		}
	}
	return { files: files.toSorted(), outside };
}

// Публикация идёт без node_modules (docs/release.md, «Why the rollout job skips install»).
test('от входа stack-engine статически импортируются только node:* и файлы движка', () => {
	const { files, outside } = staticGraph('author-bin.mjs');
	expect(outside).toStrictEqual([]);
	expect(files).toStrictEqual([
		'args.ts',
		'author-bin.mjs',
		'author-main.ts',
		'author.ts',
		'help.ts',
		'names.ts',
		'npmrc.ts',
		'registry.ts',
		'release.ts',
		'rollout.ts',
		'start.mjs',
	]);
});
