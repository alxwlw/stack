// `stack-engine create`: отказы до первой записи и файлы нового репозитория. Работу созданного репозитория — его
// workflow, проверку и выпуск — держит сторона канона: адреса продукта в шаблоне знает она.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { runAuthor } from './author.ts';
import { createCanon, render } from './create.ts';
import { npmRegistry } from './release.ts';
import { githubApi } from './rollout.ts';

// Область движка — не область канона: закрытый канон в области движка не создаётся.
const ENGINE = { name: '@tools/engine', version: '7.8.9' };

async function run(cwd: string, ...argv: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await runAuthor(
		{ argv: ['create', ...argv], env: {}, cwd, engine: ENGINE },
		{
			print: (stream, line) => void (stream === 'out' ? out : err).push(line),
			publisher: npmRegistry,
			github: githubApi,
		},
	);
	return { code, out, err };
}

const fresh = (): string => mkdtempSync(join(tmpdir(), 'stack-create-'));

const filesUnder = (dir: string): string[] =>
	readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(dir, join(e.parentPath, e.name)))
		.toSorted();

const GOOD = { package: '@acme/canon', command: 'acme', repo: 'acme/canon' };
type Flags = Partial<typeof GOOD> & { registry?: string };
const argv = (flags: Flags): string[] =>
	Object.entries({ ...GOOD, ...flags }).flatMap(([flag, value]) => [`--${flag}`, value]);

describe('отказ: код 2, одна строка, каталог не создан', () => {
	async function refusal(...args: string[]) {
		const cwd = fresh();
		const { code, out, err } = await run(cwd, 'new', ...args);
		expect({ code, out, written: readdirSync(cwd) }).toStrictEqual({
			code: 2,
			out: [],
			written: [],
		});
		expect(err).toHaveLength(1);
		return err[0];
	}

	test.each(['package', 'command', 'repo'])('нет --%s', async (flag) => {
		const without = Object.entries(GOOD).flatMap(([f, v]) => (f === flag ? [] : [`--${f}`, v]));
		const line = `create needs --${flag}. See stack-engine create --help`;
		expect(await refusal(...without)).toBe(line);
		// Пустое значение — незаданная переменная оболочки.
		expect(await refusal(...argv({ [flag]: '' }))).toBe(line);
	});

	const PACKAGE = 'an npm package name such as @acme/canon';
	const COMMAND = 'lower-case letters, digits and single hyphens, starting with a letter';
	const SECRET = 'a name GitHub allows in secrets (they cannot start with GITHUB_)';
	const LENGTH =
		'at most 24 characters (GitHub allows 34 in the name of the App, <command>-canon-bot)';
	const REPO = 'a GitHub repository such as acme/canon, without .git at the end';
	const REGISTRY = 'a host without a scheme and a trailing /, such as npm.pkg.github.com';
	test.each<[Flags, string, string]>([
		[{ package: '@acme/' }, 'package', PACKAGE],
		[{ package: 'a"b' }, 'package', PACKAGE],
		[{ package: 'a b' }, 'package', PACKAGE],
		[{ package: 'canon\nx' }, 'package', PACKAGE],
		[{ command: 'Acme' }, 'command', COMMAND],
		[{ command: "a'b" }, 'command', COMMAND],
		[{ command: 'a'.repeat(25) }, 'command', LENGTH],
		[{ command: 'a'.repeat(300) }, 'command', LENGTH],
		[{ command: 'github' }, 'command', SECRET],
		[{ command: 'github-canon' }, 'command', SECRET],
		[{ repo: 'acme' }, 'repo', REPO],
		[{ repo: 'acme/canon/x' }, 'repo', REPO],
		[{ repo: 'acme/..' }, 'repo', REPO],
		[{ repo: 'acme/.' }, 'repo', REPO],
		[{ repo: '_acme/canon' }, 'repo', REPO],
		[{ repo: 'acme/ca"non' }, 'repo', REPO],
		// Адрес клона: gh отбросил бы `.git`, а repository.url пакета — нет, и npm отверг бы выпуск.
		[{ repo: 'acme/canon.git' }, 'repo', REPO],
		[{ repo: 'acme/canon.GIT' }, 'repo', REPO],
		[{ registry: 'https://x' }, 'registry', REGISTRY],
		[{ registry: 'x/' }, 'registry', REGISTRY],
		[{ registry: "x' y" }, 'registry', REGISTRY],
		// Пустой реестр — не публичный канон: переменная с адресом не задана.
		[{ registry: '' }, 'registry', REGISTRY],
	])('%j', async (flags, flag, wanted) => {
		const value = JSON.stringify(flags[flag as keyof Flags]);
		expect(await refusal(...argv(flags))).toBe(`--${flag} must be ${wanted}, got: ${value}`);
	});

	test('--registry и имя без области', async () => {
		expect(await refusal(...argv({ package: 'canon', registry: 'npm.example.com' }))).toBe(
			'--registry needs a scoped package name such as @acme/canon',
		);
	});

	test.each(['npm.pkg.github.com', 'NPM.pkg.github.com', 'npm.pkg.github.com/other'])(
		'GitHub Packages (%s): область — не владелец репозитория',
		async (registry) => {
			expect(await refusal(...argv({ registry, repo: 'other/canon' }))).toBe(
				'GitHub Packages serves @acme only from repositories of acme, got: other/canon',
			);
		},
	);

	test('--registry и пакет в области движка: потребитель искал бы движок в закрытом реестре', async () => {
		const args = argv({ package: '@tools/canon', registry: 'npm.example.com' });
		expect(await refusal(...args)).toBe(
			'--registry cannot take @tools: the engine of the canon, @tools/engine, is on npm in that scope, and consumers would look for it in npm.example.com',
		);
	});

	test('каталог непустой или не каталог: назван путь, содержимое прежнее', async () => {
		const cwd = fresh();
		writeFileSync(join(cwd, 'notes.txt'), 'mine');
		expect(await run(cwd, '.', ...argv({}))).toStrictEqual({
			code: 2,
			out: [],
			err: [`${cwd} is not empty`],
		});
		expect(await run(cwd, 'notes.txt', ...argv({}))).toStrictEqual({
			code: 2,
			out: [],
			err: [`${join(cwd, 'notes.txt')} is not a directory`],
		});
		expect(readdirSync(cwd)).toStrictEqual(['notes.txt']);
		expect(readFileSync(join(cwd, 'notes.txt'), 'utf8')).toBe('mine');
	});

	test('каталог не создать: ошибка системы, код 1', async () => {
		const { code, err } = await run(fresh(), 'x'.repeat(300), ...argv({}));
		expect(code).toBe(1);
		expect(err[0]).toStartWith('ENAMETOOLONG');
	});
});

describe('принимается', () => {
	test.each<[string, Flags]>([
		[
			'другой реестр не связывает область с владельцем',
			{ registry: 'npm.example.com', repo: 'other/canon' },
		],
		['реестр с портом и путём', { registry: 'localhost:4873/npm' }],
		[
			'владелец на GitHub в другом регистре',
			{ registry: 'npm.pkg.github.com', repo: 'Acme/canon' },
		],
		['команда, которая только начинается с github', { command: 'githubber' }],
		['имя пакета без области', { package: 'acme-canon' }],
		['репозиторий .github', { repo: 'acme/.github' }],
		['.git внутри имени репозитория', { repo: 'acme/canon.git-mirror' }],
		['команда из 24 букв', { command: 'a'.repeat(24) }],
		['публичный канон в области движка', { package: '@tools/canon' }],
	])('%s', async (_name, flags) => {
		const cwd = fresh();
		const { code, err } = await run(cwd, 'new', ...argv(flags));
		expect({ code, err }).toStrictEqual({ code: 0, err: [] });
		expect(existsSync(join(cwd, 'new', 'README.md'))).toBe(true);
	});
});

const pathsFor = (command: string): string[] =>
	[
		'.github/workflows/ci.yml',
		'.github/workflows/publish.yml',
		'.github/workflows/rollout.yml',
		'.gitignore',
		'.prototools',
		'README.md',
		'package.json',
		'packages/canon/canon/catalogs.json',
		`packages/canon/canon/files/${command}-check.yml`,
		`packages/canon/canon/files/${command}-sync.yml`,
		'packages/canon/canon/files/agents.md',
		'packages/canon/canon/files/editorconfig',
		'packages/canon/canon/files/prototools',
		'packages/canon/canon/manifest.json',
		'packages/canon/canon/settings.json',
		'packages/canon/package.json',
		'packages/canon/schema.json',
		'packages/canon/src/cli.mjs',
		'pnpm-workspace.yaml',
	].toSorted();

const read = (dir: string, path: string): string => readFileSync(join(dir, path), 'utf8');
const readJson = (dir: string, path: string): Record<string, unknown> =>
	JSON.parse(read(dir, path)) as Record<string, unknown>;

describe.each<[string, string | undefined]>([
	['публичный', undefined],
	['закрытый', 'npm.pkg.github.com'],
])('%s канон', (_kind, registry) => {
	const dir = join(fresh(), 'canon');
	const flags: Flags = { command: 'my-canon', ...(registry === undefined ? {} : { registry }) };
	const written = createCanon({
		dir,
		...GOOD,
		...flags,
		engine: ENGINE,
	});

	test('список путей точен, отсортирован и совпадает с диском', () => {
		expect(written).toStrictEqual(pathsFor('my-canon'));
		expect(filesUnder(dir)).toStrictEqual(written);
	});

	test('меток не осталось', () => {
		// `**NAME**` — метка вне кода, которую форматтер Markdown принял за полужирный текст.
		const left = written.filter((path) => /__[A-Z]+__|\*\*[A-Z]+\*\*/.test(path + read(dir, path)));
		expect(left).toStrictEqual([]);
		expect(read(dir, 'README.md')).toStartWith('# `@acme/canon`\n');
	});

	test('реестр назван только у закрытого', () => {
		const naming = written.filter((path) => /registry/i.test(read(dir, path)));
		expect(naming).toStrictEqual(
			registry === undefined
				? []
				: [
						'.github/workflows/publish.yml',
						'README.md',
						'packages/canon/canon/files/my-canon-check.yml',
						'packages/canon/canon/files/my-canon-sync.yml',
						'packages/canon/package.json',
					],
		);
	});

	test('секреты названы от команды', () => {
		const names = written
			.filter((path) => path.endsWith('.yml'))
			.flatMap((path) => read(dir, path).match(/secrets\.\w+/g) ?? []);
		expect([...new Set(names)].toSorted()).toStrictEqual([
			'secrets.MY_CANON_BOT_APP_ID',
			'secrets.MY_CANON_BOT_PRIVATE_KEY',
			...(registry === undefined
				? []
				: ['secrets.MY_CANON_PUBLISH_TOKEN', 'secrets.MY_CANON_REGISTRY_TOKEN']),
		]);
	});

	test('манифест пакета: имя, команда, репозиторий, реестр и движок точной версией', () => {
		expect(readJson(dir, 'packages/canon/package.json')).toMatchObject({
			name: '@acme/canon',
			version: '0.1.0',
			bin: { 'my-canon': 'src/cli.mjs' },
			repository: {
				type: 'git',
				url: 'git+https://github.com/acme/canon.git',
				directory: 'packages/canon',
			},
		});
		const { dependencies, publishConfig } = readJson(dir, 'packages/canon/package.json');
		expect(dependencies).toStrictEqual({ '@tools/engine': '7.8.9' });
		expect(publishConfig).toStrictEqual(
			registry === undefined
				? { access: 'public', provenance: true }
				: { registry: 'https://npm.pkg.github.com' },
		);
		expect(readJson(dir, 'package.json')).toMatchObject({
			private: true,
			devDependencies: { '@tools/engine': '7.8.9' },
		});
		expect(read(dir, 'packages/canon/src/cli.mjs')).toBe(
			"#!/usr/bin/env node\nimport { start } from '@tools/engine/start';\n\nawait start(new URL('..', import.meta.url));\n",
		);
	});

	test('настройки: имя файла и команда, свои пакеты — вся область, сам пакет — в каталоге dev', () => {
		expect(readJson(dir, 'packages/canon/canon/settings.json')).toMatchObject({
			command: 'my-canon',
			configFile: '.my-canon.jsonc',
			ownPackages: ['@acme/'],
			groups: [],
		});
		expect(readJson(dir, 'packages/canon/canon/catalogs.json')).toStrictEqual({
			dev: { '@acme/canon': '0.1.0' },
		});
	});
});

// Хост реестра не различает регистр, а ключ токена в npmrc различает: в файлы он идёт строчным, путь — как есть.
test.each([
	['NPM.pkg.GitHub.com', 'npm.pkg.github.com'],
	['LocalHost:4873/Npm', 'localhost:4873/Npm'],
])('--registry %s пишется в файлы как %s', async (registry, written) => {
	const cwd = fresh();
	const { code } = await run(cwd, 'new', ...argv({ registry }));
	expect(code).toBe(0);
	const dir = join(cwd, 'new');
	expect(readJson(dir, 'packages/canon/package.json').publishConfig).toStrictEqual({
		registry: `https://${written}`,
	});
	expect(read(dir, '.github/workflows/publish.yml')).toContain(`registry: '${written}'`);
	expect(filesUnder(dir).filter((path) => read(dir, path).includes(registry))).toStrictEqual([]);
});

// Значения встают в текст как есть. Имена, которые YAML без кавычек прочёл бы не строкой, проверяют кавычки шаблона.
test.each<[string, Flags]>([
	['null', { command: 'null', package: '1.10' }],
	['true', { command: 'true', package: '@1.10/2', repo: '1/2', registry: '1.5' }],
])('каждый файл разбирается, значения доходят строками: команда %s', async (command, flags) => {
	const cwd = fresh();
	mkdirSync(join(cwd, 'canon')); // пустой каталог годится
	const wanted = { ...GOOD, ...flags };
	const r = await run(cwd, 'canon', ...argv(flags));
	const dir = join(cwd, 'canon');
	expect(r).toStrictEqual({
		code: 0,
		out: [...pathsFor(command), `Next: README.md in ${dir}`],
		err: [],
	});
	const parsed: Record<string, string[]> = { json: [], yml: [], toml: [] };
	for (const path of filesUnder(dir)) {
		const text = read(dir, path);
		if (path.endsWith('.json')) {
			JSON.parse(text);
			parsed['json']?.push(path);
		} else if (/\.ya?ml$/.test(path)) {
			parseYaml(text);
			parsed['yml']?.push(path);
		} else if (path.endsWith('prototools')) {
			Bun.TOML.parse(text);
			parsed['toml']?.push(path);
		}
	}
	expect(Object.values(parsed).map((paths) => paths.length)).toStrictEqual([6, 6, 2]);

	const job = (file: string, name: string) =>
		(
			parseYaml(read(dir, file)) as {
				name: unknown;
				jobs: Record<string, { with?: Record<string, unknown> } | undefined>;
			}
		).jobs[name]?.with;
	const closed =
		wanted.registry === undefined
			? {}
			: { registry: wanted.registry, 'registry-scope': wanted.package.split('/')[0] };
	expect(job(`packages/canon/canon/files/${command}-check.yml`, 'check')).toStrictEqual({
		package: wanted.package,
		command,
		config: `.${command}.jsonc`,
		...closed,
	});
	expect(job(`packages/canon/canon/files/${command}-sync.yml`, 'sync')).toStrictEqual({
		version: '${{ inputs.version }}',
		package: wanted.package,
		...closed,
	});
	expect(job('.github/workflows/publish.yml', 'publish') ?? {}).toStrictEqual(closed);
});

test('без области свой пакет — точное имя', () => {
	const dir = join(fresh(), 'canon');
	createCanon({ dir, ...GOOD, package: 'acme-canon', engine: ENGINE });
	expect(readJson(dir, 'packages/canon/canon/settings.json')['ownPackages']).toStrictEqual([
		'acme-canon',
	]);
});

test('render: метка заменяется, приставка секрета не съедает подчёркивание, незнакомая метка — ошибка', () => {
	const values = { owner: 'acme', prefix: 'A_B' };
	expect(render('__OWNER__/app: __PREFIX___KEY', values)).toBe('acme/app: A_B_KEY');
	expect(() => render('__OTHER__', values)).toThrow('the template has no value for __OTHER__');
	expect(() => render('__SCOPE__', { scope: undefined })).toThrow(
		'the template has no value for __SCOPE__',
	);
	// Ключ прототипа — не значение.
	expect(() => render('__CONSTRUCTOR__', {})).toThrow('__CONSTRUCTOR__');
});
