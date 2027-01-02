// `keepcanon create`: refusals before the first write, and the files of a new repository. How the created
// repository works (its workflows, check and release) is tested on the canon side, which knows the product addresses in
// the template.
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

import { type Engine, runAuthor } from './author.ts';
import { createCanon, render } from './create.ts';
import { npmRegistry } from './release.ts';
import { githubApi } from './rollout.ts';

// The engine's scope is not the canon's: a closed canon is not created in the engine's scope.
const ENGINE = { name: '@tools/engine', version: '7.8.9', dependencies: {} };

const run = (cwd: string, ...argv: string[]) => runAs(ENGINE, cwd, ...argv);

async function runAs(engine: Engine, cwd: string, ...argv: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await runAuthor(
		{ argv: ['create', ...argv], env: {}, cwd, engine },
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

describe('refusal: code 2, one line, no directory created', () => {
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

	test.each(['package', 'command', 'repo'])('no --%s', async (flag) => {
		const without = Object.entries(GOOD).flatMap(([f, v]) => (f === flag ? [] : [`--${f}`, v]));
		const line = `create needs --${flag}. See keepcanon create --help`;
		expect(await refusal(...without)).toBe(line);
		// An empty value is an unset shell variable.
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
		// A clone URL: gh would drop `.git`, the package's repository.url would not, and npm would reject the release.
		[{ repo: 'acme/canon.git' }, 'repo', REPO],
		[{ repo: 'acme/canon.GIT' }, 'repo', REPO],
		[{ registry: 'https://x' }, 'registry', REGISTRY],
		[{ registry: 'x/' }, 'registry', REGISTRY],
		[{ registry: "x' y" }, 'registry', REGISTRY],
		// An empty registry is not a public canon: the variable holding the address is unset.
		[{ registry: '' }, 'registry', REGISTRY],
	])('%j', async (flags, flag, wanted) => {
		const value = JSON.stringify(flags[flag as keyof Flags]);
		expect(await refusal(...argv(flags))).toBe(`--${flag} must be ${wanted}, got: ${value}`);
	});

	test('--registry with an unscoped name', async () => {
		expect(await refusal(...argv({ package: 'canon', registry: 'npm.example.com' }))).toBe(
			'--registry needs a scoped package name such as @acme/canon',
		);
	});

	test.each(['npm.pkg.github.com', 'NPM.pkg.github.com', 'npm.pkg.github.com/other'])(
		'GitHub Packages (%s): the scope is not the repository owner',
		async (registry) => {
			expect(await refusal(...argv({ registry, repo: 'other/canon' }))).toBe(
				'GitHub Packages serves @acme only from repositories of acme, got: other/canon',
			);
		},
	);

	test('--registry with a package in the engine scope: a consumer would look for the engine in the closed registry', async () => {
		const args = argv({ package: '@tools/canon', registry: 'npm.example.com' });
		expect(await refusal(...args)).toBe(
			'--registry cannot take @tools: the engine of the canon, @tools/engine, is on npm in that scope, and consumers would look for it in npm.example.com',
		);
	});

	// The engine itself has no scope; the scope of one of its dependencies is as unreachable through another registry.
	test('--registry with a package in the scope of a dependency of the engine', async () => {
		const engine = {
			name: 'keepcanon',
			version: '1.31.0',
			dependencies: { json5: '^2.2.3', '@tools/rules': '1.31.0' },
		};
		const cwd = fresh();
		const registry = 'npm.example.com';
		const closed = await runAs(engine, cwd, 'new', ...argv({ package: '@tools/canon', registry }));
		expect({ code: closed.code, written: readdirSync(cwd) }).toStrictEqual({
			code: 2,
			written: [],
		});
		expect(closed.err).toStrictEqual([
			'--registry cannot take @tools: a dependency of the engine, @tools/rules, is on npm in that scope, and consumers would look for it in npm.example.com',
		]);
		const other = await runAs(engine, cwd, 'new', ...argv({ package: '@acme/canon', registry }));
		expect({ code: other.code, err: other.err }).toStrictEqual({ code: 0, err: [] });
	});

	test('a directory that is not empty or not a directory: the path is named, the content is unchanged', async () => {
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

	test('a directory that cannot be created: a system error, code 1', async () => {
		const { code, err } = await run(fresh(), 'x'.repeat(300), ...argv({}));
		expect(code).toBe(1);
		expect(err[0]).toStartWith('ENAMETOOLONG');
	});
});

describe('accepted', () => {
	test.each<[string, Flags]>([
		[
			'another registry does not tie the scope to the owner',
			{ registry: 'npm.example.com', repo: 'other/canon' },
		],
		['a registry with a port and a path', { registry: 'localhost:4873/npm' }],
		['the GitHub owner in another case', { registry: 'npm.pkg.github.com', repo: 'Acme/canon' }],
		['a command that only starts with github', { command: 'githubber' }],
		['an unscoped package name', { package: 'acme-canon' }],
		['the .github repository', { repo: 'acme/.github' }],
		['.git inside the repository name', { repo: 'acme/canon.git-mirror' }],
		['a command of 24 letters', { command: 'a'.repeat(24) }],
		['a public canon in the engine scope', { package: '@tools/canon' }],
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
		`packages/canon/canon/files/${command}-lint.yml`,
		`packages/canon/canon/files/${command}-sync.yml`,
		'packages/canon/canon/files/agents.md',
		'packages/canon/canon/files/editorconfig',
		'packages/canon/canon/files/oxlintrc.json',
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
	['public', undefined],
	['closed', 'npm.pkg.github.com'],
])('%s canon', (_kind, registry) => {
	const dir = join(fresh(), 'canon');
	const flags: Flags = { command: 'my-canon', ...(registry === undefined ? {} : { registry }) };
	const written = createCanon({
		dir,
		...GOOD,
		...flags,
		engine: ENGINE,
	});

	test('the list of paths is exact, sorted and matches the disk', () => {
		expect(written).toStrictEqual(pathsFor('my-canon'));
		expect(filesUnder(dir)).toStrictEqual(written);
	});

	test('no placeholders remain', () => {
		// `**NAME**` is a placeholder outside code that the Markdown formatter took for bold text.
		const left = written.filter((path) => /__[A-Z]+__|\*\*[A-Z]+\*\*/.test(path + read(dir, path)));
		expect(left).toStrictEqual([]);
		expect(read(dir, 'README.md')).toStartWith('# `@acme/canon`\n');
	});

	test('only the closed canon names a registry', () => {
		const naming = written.filter((path) => /registry/i.test(read(dir, path)));
		expect(naming).toStrictEqual(
			registry === undefined
				? []
				: [
						'.github/workflows/publish.yml',
						'README.md',
						'packages/canon/canon/files/my-canon-check.yml',
						'packages/canon/canon/files/my-canon-lint.yml',
						'packages/canon/canon/files/my-canon-sync.yml',
						'packages/canon/package.json',
					],
		);
	});

	test('secrets are named after the command', () => {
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

	test('package manifest: name, command, repository, registry and the engine at an exact version', () => {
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

	test('settings: the file name and command, own packages are the whole scope, the package is in the dev catalog', () => {
		expect(readJson(dir, 'packages/canon/canon/settings.json')).toMatchObject({
			command: 'my-canon',
			configFile: '.my-canon.jsonc',
			ownPackages: ['@acme/'],
			groups: [],
		});
		expect(readJson(dir, 'packages/canon/canon/catalogs.json')).toStrictEqual({
			dev: { '@acme/canon': '0.1.0', oxlint: expect.any(String) as unknown },
		});
	});
});

// The README takes the name as it is: without a scope there is nothing to put where a scope would stand.
test('a name without a scope and a command of 24 characters: no marks are left, the README names the package', async () => {
	const cwd = fresh();
	const command = 'a'.repeat(24);
	const { code } = await run(cwd, 'new', ...argv({ package: 'acme-canon', command }));
	expect(code).toBe(0);
	const dir = join(cwd, 'new');
	const left = filesUnder(dir).filter((path) => /__[A-Z]+__/.test(path + read(dir, path)));
	expect(left).toStrictEqual([]);
	const readme = read(dir, 'README.md');
	const fragment = /^```yaml\n([\s\S]*?)^```$/m.exec(readme)?.[1] ?? '';
	expect(parseYaml(fragment)).toStrictEqual({
		minimumReleaseAgeExclude: [
			'acme-canon',
			'@tools/engine',
			expect.stringMatching(/\/repo-rules$/) as unknown,
		],
	});
	expect(readme).toContain('\npnpm add -D --save-catalog-name=dev acme-canon oxlint\n');
});

// A registry host is case-insensitive, the npmrc token key is not: files get the host in lower case, the path as is.
test.each([
	['NPM.pkg.GitHub.com', 'npm.pkg.github.com'],
	['LocalHost:4873/Npm', 'localhost:4873/Npm'],
])('--registry %s is written into the files as %s', async (registry, written) => {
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

// Values go into the text as is. Names that YAML would read unquoted as non-strings test the template's quotes.
test.each<[string, Flags]>([
	['null', { command: 'null', package: '1.10' }],
	['true', { command: 'true', package: '@1.10/2', repo: '1/2', registry: '1.5' }],
])('every file parses and values arrive as strings: command %s', async (command, flags) => {
	const cwd = fresh();
	mkdirSync(join(cwd, 'canon')); // an empty directory is fine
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
	expect(Object.values(parsed).map((paths) => paths.length)).toStrictEqual([7, 7, 2]);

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

test('without a scope the own package is the exact name', () => {
	const dir = join(fresh(), 'canon');
	createCanon({ dir, ...GOOD, package: 'acme-canon', engine: ENGINE });
	expect(readJson(dir, 'packages/canon/canon/settings.json')['ownPackages']).toStrictEqual([
		'acme-canon',
	]);
});

test('render: a placeholder is replaced, a secret prefix does not eat the underscore, an unknown one is an error', () => {
	const values = { owner: 'acme', prefix: 'A_B' };
	expect(render('__OWNER__/app: __PREFIX___KEY', values)).toBe('acme/app: A_B_KEY');
	expect(() => render('__OTHER__', values)).toThrow('the template has no value for __OTHER__');
	expect(() => render('__SCOPE__', { scope: undefined })).toThrow(
		'the template has no value for __SCOPE__',
	);
	// A prototype key is not a value.
	expect(() => render('__CONSTRUCTOR__', {})).toThrow('__CONSTRUCTOR__');
});
