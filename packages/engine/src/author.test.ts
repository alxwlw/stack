// The keepcanon canon author command: help, arguments, the canon package and the registry choice, through runAuthor on
// temporary trees; the process tests cover only what node, the shebang and PATH do.
import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { AUTHOR_COMMANDS, runAuthor } from './author.ts';
import { parseNpmrc } from './npmrc.ts';
import {
	canonPackageDir,
	npmRegistry,
	publishArgs,
	publishTargets,
	releasePackages,
} from './release.ts';
import { githubApi } from './rollout.ts';
import { ROOT, testEnv } from './testkit.ts';

const BIN = join(ROOT, 'packages', 'engine', 'src', 'author-bin.mjs');
// The name and version are fake: the command takes them from its input, not from its own text.
const ENGINE = { name: '@acme/engine', version: '7.8.9', dependencies: {} };

function tree(files: Record<string, unknown>): string {
	const root = mkdtempSync(join(tmpdir(), 'stack-author-'));
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(
			join(root, path),
			typeof content === 'string' ? content : JSON.stringify(content),
		);
	}
	return root;
}

async function run(argv: string[], cwd = tree({}), env: NodeJS.ProcessEnv = {}) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await runAuthor(
		{ argv, env, cwd, engine: ENGINE },
		{
			print: (stream, line) => void (stream === 'out' ? out : err).push(line),
			publisher: npmRegistry,
			github: githubApi,
		},
	);
	return { code, out: out.join('\n'), err: err.join('\n') };
}

const GENERAL_HELP = `Usage: keepcanon <command> [options]

Creates a canon repository and releases it. Every command but create runs from its root.

Commands:
  create         write the repository of a new canon
  version        write one version into every package
  sync-version   carry the version of the packages into the rest
  check-tag      refuse a tag that disagrees with a package
  publish        publish the packages and wait for the registry
  release-notes  print the text of a GitHub Release
  rollout        dispatch the sync workflow to every consumer
  schema         write schema.json of the canon package

Options:
  -h, --help  show this help; "keepcanon <command> --help" describes a command
  --version   print the name and the version of the engine`;

// The end of a command's help: flags and exit codes.
const tail = (...exits: string[]) =>
	`\n\nOptions:\n  -h, --help  show this help\n\nExit codes:\n${exits.map((e, code) => `  ${code}  ${e}`).join('\n')}`;
const WRITTEN = ['the versions are written', 'the version could not be written', 'usage error'];

describe('help and arguments', () => {
	const COMMANDS = [
		'create',
		'version',
		'sync-version',
		'check-tag',
		'publish',
		'release-notes',
		'rollout',
		'schema',
	];

	test.each([['--help'], ['-h']])('%s: general help to stdout, code 0', async (flag) => {
		const r = await run([flag]);
		expect({ code: r.code, err: r.err }).toStrictEqual({ code: 0, err: '' });
		expect(r.out).toBe(GENERAL_HELP);
	});

	test('no arguments: the same help to stderr, code 2', async () => {
		const r = await run([]);
		expect({ code: r.code, out: r.out }).toStrictEqual({ code: 2, out: '' });
		expect(r.err).toBe((await run(['--help'])).out);
	});

	test('publish --help: command help to stdout, code 0, registry and tree are not read', async () => {
		const r = await run(['publish', '--help']);
		expect({ code: r.code, err: r.err }).toStrictEqual({ code: 0, err: '' });
		expect(r.out).toStartWith('Usage: keepcanon publish\n\nPublishes every package of');
		expect(r.out).toContain('publishConfig.registry');
		// The help is wrapped to width, so the line breaks are joined.
		expect(r.out.replaceAll('\n', ' ')).toContain(
			'a package after the packages of the repository it needs, otherwise in the order of their directories',
		);
		expect(r.out).toContain('Needs NPM');
		expect(r.out).toEndWith(
			tail(
				'every version is in the registry',
				'a package is not published or not served',
				'usage error',
			),
		);
	});

	test.each<[string, string, string[]]>([
		['version', 'version <X.Y.Z>', WRITTEN],
		['sync-version', 'sync-version', WRITTEN],
		[
			'check-tag',
			'check-tag <tag>',
			[
				'every package has that version',
				'a version differs, the tag is not a version tag, or there are two canon packages',
				'usage error',
			],
		],
		[
			'release-notes',
			'release-notes <tag>',
			[
				'the text is printed',
				'no package says anything about that version, or the tag is not a version tag',
				'usage error',
			],
		],
	])('help %s: usage, description and exit codes', async (name, usageLine, exits) => {
		const { out } = await run([name, '-h']);
		expect(out).toStartWith(`Usage: keepcanon ${usageLine}\n\n`);
		expect(out).toEndWith(tail(...exits));
	});

	test.each<[string, string, string, string[]]>([
		[
			'rollout',
			'rollout [--list]',
			'--list      print the repositories of the next rollout and dispatch nothing',
			['every consumer was reached', 'a failure, or there is no consumer', 'usage error'],
		],
		[
			'schema',
			'schema [--check]',
			'--check     write nothing; fail when the file differs',
			[
				'the file is written, or with --check is up to date',
				'the canon could not be read, or with --check the file is stale',
				'usage error',
			],
		],
	])('help %s: usage, flag and exit codes', async (name, usageLine, flag, exits) => {
		const { out } = await run([name, '-h']);
		expect(out).toStartWith(`Usage: keepcanon ${usageLine}\n\n`);
		expect(out).toContain(`\nOptions:\n  ${flag}\n  -h, --help  show this help\n`);
		expect(out).toEndWith(
			`\n\nExit codes:\n${exits.map((e, code) => `  ${code}  ${e}`).join('\n')}`,
		);
	});

	test('release-notes help names what is collected, what is left out and that nothing is sent', async () => {
		// The help is wrapped to width, so the line breaks are joined.
		const text = (await run(['release-notes', '-h'])).out.replaceAll('\n', ' ');
		expect(text).toContain(
			'what the changelog of every package of packages/* that is not private says',
		);
		expect(text).toContain(
			'A package without a CHANGELOG.md, without a section for the version, or whose section says "No changes in this release." or names updated dependencies only is left out.',
		);
		expect(text).toContain('The text goes to stdout. Nothing is sent or written.');
	});

	test('create help: required flags without brackets, the registry in brackets', async () => {
		const { out } = await run(['create', '-h']);
		expect(out).toStartWith(
			'Usage: keepcanon create <dir> --package <name> --command <name> --repo <owner/name> [--registry <host>]\n\nWrites a repository with a small canon in packages/canon,',
		);
		expect(out).toContain('\n  --repo <owner/name>  GitHub repository the canon will live in');
		expect(out).toContain('The directory must be new or empty.');
		expect(out).toEndWith(
			'\n\nExit codes:\n  0  the files are written\n  1  a file could not be written\n  2  usage error',
		);
	});

	test('rollout help names the workflow file, the environment variables and the --list ban in Actions', async () => {
		const text = (await run(['rollout', '-h'])).out.replaceAll('\n', ' ');
		expect(text).toContain(
			'Dispatches "<command>-sync.yml", named after the command of the canon,',
		);
		expect(text).toContain(
			'Needs STACK_BOT_APP_ID and STACK_BOT_PRIVATE_KEY in the environment, and VERSION',
		);
		expect(text).toContain('ROLLOUT_WAVE_SIZE and ROLLOUT_WAVE_PAUSE_MINUTES');
		expect(text).toContain(
			'--list is the one mode that prints repository names, and it does not run in Actions.',
		);
	});

	test('an unknown command: code 2 with the list of commands', async () => {
		expect(await run(['nope'])).toStrictEqual({
			code: 2,
			out: '',
			err: `unknown command "nope". Available: ${COMMANDS.join(', ')}`,
		});
	});

	test.each<[string[], string]>([
		[['publish', '--bogus'], "Unknown option '--bogus'. See keepcanon publish --help"],
		[['--bogus'], "Unknown option '--bogus'. See keepcanon --help"],
		[['version'], 'version needs <X.Y.Z>. See keepcanon version --help'],
		[['create', '--repo', 'a/b'], 'create needs <dir>. See keepcanon create --help'],
		[['check-tag'], 'check-tag needs <tag>. See keepcanon check-tag --help'],
		[['check-tag', ''], 'check-tag needs <tag>. See keepcanon check-tag --help'],
		[['release-notes'], 'release-notes needs <tag>. See keepcanon release-notes --help'],
		[['version', ''], 'version needs <X.Y.Z>. See keepcanon version --help'],
		[['publish', 'dry-run'], 'unexpected argument "dry-run". See keepcanon publish --help'],
		[['version', '1.2.3', '4.5.6'], 'unexpected argument "4.5.6". See keepcanon version --help'],
		[
			['publish'],
			'publish needs NPM, the absolute path to the npm CLI, in the environment. See keepcanon publish --help',
		],
	])('%j: code 2 and one line', async (argv, err) => {
		expect(await run(argv)).toStrictEqual({ code: 2, out: '', err });
	});

	test('--version prints the engine name and version from the input', async () => {
		expect(await run(['--version'])).toStrictEqual({
			code: 0,
			out: '@acme/engine 7.8.9',
			err: '',
		});
	});

	// The mechanism for commands with flags: an entry of its own for the duration of the test.
	describe('a command with flags', () => {
		const seen: unknown[] = [];
		beforeAll(() => {
			AUTHOR_COMMANDS['probe'] = {
				flags: { list: { text: 'only list' }, to: { value: '<dir>', text: 'where' } },
				summary: 'probe',
				about: ['Probe.'],
				exits: {},
				run({ flags }) {
					seen.push({ ...flags });
					return Promise.resolve(1);
				},
			};
		});
		afterAll(() => {
			delete AUTHOR_COMMANDS['probe'];
		});

		test('a flag value is not taken for the command, flags reach the command', async () => {
			expect((await run(['--to', 'x', 'probe', '--list'])).code).toBe(1);
			expect(seen).toStrictEqual([{ to: 'x', list: true }]);
		});

		test('help names a flag with a value and one without', async () => {
			const r = await run(['probe', '--help']);
			expect(r.out).toStartWith('Usage: keepcanon probe [--list] [--to <dir>]\n');
			expect(r.out).toContain('--list      only list\n');
		});

		test('a flag of another command is an Unknown option', async () => {
			const r = await run(['publish', '--list']);
			expect(r.err).toBe("Unknown option '--list'. See keepcanon publish --help");
		});
	});
});

// A fake npm CLI: logs the arguments and a marker from the environment it was given.
function loggingNpm(root: string) {
	const log = join(root, 'npm.log');
	const cli = join(root, 'npm.js');
	writeFileSync(
		cli,
		`require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify([...process.argv.slice(2), process.env.ACME_MARK]) + '\\n');\n`,
	);
	return { cli, log, calls: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') };
}

const canonFiles = (dir: string, catalogs: unknown = {}) => ({
	[`packages/${dir}/canon/settings.json`]: { command: 'acme' },
	[`packages/${dir}/canon/catalogs.json`]: catalogs,
	[`packages/${dir}/package.json`]: { name: `@acme/${dir}`, version: '1.0.0' },
});

describe('commands on a repository tree', () => {
	test.each([[['publish']], [['sync-version']]])(
		'%j with every package private: code 1 and "nothing to publish"',
		async (argv) => {
			const root = tree({
				'packages/lib/package.json': { name: '@acme/lib', version: '1.0.0', private: true },
			});
			const npmrc = join(root, 'npmrc');
			writeFileSync(npmrc, 'registry=http://127.0.0.1:1/\n');
			expect(
				await run(argv, root, testEnv({ NPM: '/nowhere', NPM_CONFIG_USERCONFIG: npmrc })),
			).toStrictEqual({
				code: 1,
				out: '',
				err: 'nothing to publish: every package of packages/* is private, or there is none',
			});
		},
	);

	const repo = () => tree({ 'packages/lib/package.json': { name: '@acme/lib', version: '1.0.0' } });

	test('check-tag: the version of the package gives code 0, another code 1', async () => {
		const root = repo();
		expect(await run(['check-tag', 'v1.0.0'], root)).toStrictEqual({ code: 0, out: '', err: '' });
		expect(await run(['check-tag', 'v2.0.0'], root)).toStrictEqual({
			code: 1,
			out: '',
			err: 'tag v2.0.0; package versions: lib=1.0.0',
		});
	});

	test('release-notes: the text on stdout with code 0, a version nobody wrote about with code 1', async () => {
		const root = tree({
			'packages/lib/package.json': { name: '@acme/lib', version: '1.30.0' },
			'packages/lib/CHANGELOG.md': '# @acme/lib\n\n## 1.30.0\n\n- 1111111: New.\n',
		});
		expect(await run(['release-notes', 'v1.30.0'], root)).toStrictEqual({
			code: 0,
			out: '## @acme/lib\n\n- 1111111: New.',
			err: '',
		});
		expect(await run(['release-notes', 'v1.31.0'], root)).toStrictEqual({
			code: 1,
			out: '',
			err: 'no changelog of packages/* says anything about 1.31.0',
		});
	});

	test('sync-version: the manifest version reaches the canon package catalog, code 0', async () => {
		const root = tree(canonFiles('canon', { dev: { '@acme/canon': '0.9.0' } }));
		expect(await run(['sync-version'], root)).toStrictEqual({ code: 0, out: '', err: '' });
		expect(
			JSON.parse(readFileSync(join(root, 'packages/canon/canon/catalogs.json'), 'utf8')),
		).toStrictEqual({ dev: { '@acme/canon': '1.0.0' } });
	});
});

describe('canon package', () => {
	// Two canon packages of one version; NPM logs each of its calls.
	test.each([[['check-tag', 'v1.0.0']], [['publish']]])(
		'two canon packages: %j gives code 1 with both directories, npm is not called',
		async (argv) => {
			const root = tree({ ...canonFiles('b'), ...canonFiles('a') });
			const npm = loggingNpm(root);
			// The registry is a closed port: should the command reach publishing, nothing goes outside.
			const npmrc = join(root, 'npmrc');
			writeFileSync(npmrc, 'registry=http://127.0.0.1:1/\n');
			expect(
				await run(argv, root, testEnv({ NPM: npm.cli, NPM_CONFIG_USERCONFIG: npmrc })),
			).toStrictEqual({ code: 1, out: '', err: 'two canon packages: packages/a, packages/b' });
			expect(npm.calls()).toBe('');
		},
	);

	test('canonPackageDir: the directory with canon/settings.json and the command from it', () => {
		const root = tree({ ...canonFiles('canon'), 'packages/lib/package.json': {} });
		expect(canonPackageDir(root)).toStrictEqual({ dir: 'canon', command: 'acme' });
	});

	test.each([
		['there are no canon packages', { 'packages/lib/package.json': {} }],
		['there is no packages directory', {}],
	])('canonPackageDir: %s — undefined', (_name, files) => {
		expect(canonPackageDir(tree(files))).toBeUndefined();
	});

	test.each<[string, unknown]>([
		['not a command name', { command: 'Acme Tool' }],
		['not a string', { command: 7 }],
		['absent', {}],
	])(
		'canonPackageDir: a command in settings.json that is %s is an error with the path',
		(_name, content) => {
			const root = tree({ 'packages/canon/canon/settings.json': content });
			expect(() => canonPackageDir(root)).toThrow(
				'packages/canon/canon/settings.json: "command" is not a command name',
			);
		},
	);

	test('two canon packages: code 1 with both directories, nothing is written', async () => {
		const root = tree({ ...canonFiles('b'), ...canonFiles('a') });
		const manifest = join(root, 'packages', 'a', 'package.json');
		const before = readFileSync(manifest, 'utf8');
		expect(await run(['version', '2.0.0'], root)).toStrictEqual({
			code: 1,
			out: '',
			err: 'two canon packages: packages/a, packages/b',
		});
		expect(readFileSync(manifest, 'utf8')).toBe(before);
	});

	test('the version is set in catalog entries named after repository packages, others of the same scope are left alone', async () => {
		const catalogs = {
			dev: { '@acme/canon': '1.0.0', '@acme/lib': '1.0.0', '@acme/other': '1.0.0' },
		};
		const root = tree({
			...canonFiles('canon', catalogs),
			'packages/lib/package.json': { name: '@acme/lib', version: '1.0.0' },
		});
		expect((await run(['version', '2.0.0'], root)).code).toBe(0);
		expect(
			JSON.parse(readFileSync(join(root, 'packages/canon/canon/catalogs.json'), 'utf8')),
		).toStrictEqual({
			dev: { '@acme/canon': '2.0.0', '@acme/lib': '2.0.0', '@acme/other': '1.0.0' },
		});
	});

	test('without a canon package the version is set in the packages, the catalog step is skipped', async () => {
		const root = tree({ 'packages/lib/package.json': { name: '@acme/lib', version: '1.0.0' } });
		expect(await run(['version', '2.0.0'], root)).toStrictEqual({ code: 0, out: '', err: '' });
		expect(releasePackages(root).map((p) => p.version)).toStrictEqual(['2.0.0']);
	});
});

const pkg = { dir: 'a', name: '@acme/a', version: '1.0.0', published: true, needs: [] };

describe('package registry', () => {
	test('publishArgs: npm gets provenance and public, a registry of its own neither', () => {
		expect(publishArgs(pkg)).toStrictEqual(['publish', '--provenance', '--access', 'public']);
		expect(publishArgs({ ...pkg, registry: 'https://r.example' })).toStrictEqual(['publish']);
	});

	test('publishConfig.registry is read from the manifest, without it there is no field', () => {
		const root = tree({
			'packages/a/package.json': { publishConfig: { registry: 'https://r.example' } },
			'packages/b/package.json': { publishConfig: { access: 'public' } },
		});
		const [a, b] = releasePackages(root);
		expect(a?.registry).toBe('https://r.example');
		expect(b).not.toHaveProperty('registry');
	});

	test.each<[string, unknown]>([
		['an empty string', ''],
		['not a URL', 'r.example'],
		['a number', 7],
		['null', null],
		['an array with a URL', ['https://r.example']],
	])('publishConfig.registry is %s: an error, not a publish to npm', (_name, registry) => {
		const root = tree({ 'packages/a/package.json': { publishConfig: { registry } } });
		expect(() => releasePackages(root)).toThrow(
			'packages/a/package.json: "publishConfig.registry" must be an http(s) URL',
		);
	});

	const npmrc = parseNpmrc(
		'@acme:registry=https://scoped.example/\n//own.example/:_authToken=t\n',
		{},
	);

	test("publishTargets: the package's own registry with a token, otherwise the registry of the npmrc", () => {
		const own = { ...pkg, dir: 'b', name: 'b', registry: 'https://own.example/' };
		const targets = publishTargets([pkg, own], npmrc);
		expect(targets('b')).toStrictEqual({ url: 'https://own.example', token: 't' });
		expect(targets('@acme/a')).toStrictEqual({ url: 'https://scoped.example' });
	});

	test('publishTargets: a scope in npmrc pointing to another registry is an error with both URLs', () => {
		const targets = publishTargets([{ ...pkg, registry: 'https://own.example' }], npmrc);
		expect(() => targets('@acme/a')).toThrow(
			'@acme/a: "publishConfig.registry" is https://own.example, but the npmrc of the job gives its scope https://scoped.example, and npm would publish there',
		);
	});

	test('publishTargets: a scope in npmrc pointing to the same place gives the same registry', () => {
		const targets = publishTargets([{ ...pkg, registry: 'https://scoped.example' }], npmrc);
		expect(targets('@acme/a')).toStrictEqual({ url: 'https://scoped.example' });
	});
});

// The whole publish against a registry of its own on loopback: npm is fake and only writes argv, the registry shows the
// version after its call. A foreign request to the port (not under /own/) gets 404 and is not recorded.
describe('publish to a registry of its own', () => {
	let status = 200;
	let log = '';
	const asked: string[] = [];
	let server: ReturnType<typeof Bun.serve>;
	let url = '';
	beforeAll(() => {
		server = Bun.serve({
			port: 0,
			hostname: '127.0.0.1',
			fetch(req) {
				const { pathname } = new URL(req.url);
				if (!pathname.startsWith('/own/')) return new Response(null, { status: 404 });
				asked.push(`${req.method} ${pathname} ${req.headers.get('authorization')}`);
				if (status !== 200) return new Response(null, { status });
				if (req.method === 'HEAD') return new Response(null);
				const versions = existsSync(log) ? { '1.0.0': { dist: { tarball: `${url}/a.tgz` } } } : {};
				return Response.json({ versions });
			},
		});
		url = `http://127.0.0.1:${server.port}/own`;
	});
	afterAll(async () => {
		await server.stop(true);
	});

	async function publish(more: Record<string, unknown> = {}, scopes = '') {
		const root = tree({
			'packages/a/package.json': {
				name: '@acme/a',
				version: '1.0.0',
				publishConfig: { registry: url },
			},
			...more,
		});
		const npm = loggingNpm(root);
		log = npm.log;
		asked.length = 0;
		const npmrc = join(root, 'npmrc');
		writeFileSync(npmrc, `${scopes}//127.0.0.1:${server.port}/own/:_authToken=secret\n`);
		const r = await run(
			['publish'],
			root,
			testEnv({ NPM: npm.cli, NPM_CONFIG_USERCONFIG: npmrc, ACME_MARK: 'from input' }),
		);
		return { ...r, published: npm.calls() };
	}

	test('the scope of the second package points to another registry: code 1 before the first npm call', async () => {
		status = 200;
		const r = await publish(
			{
				'packages/b/package.json': {
					name: '@other/b',
					version: '1.0.0',
					publishConfig: { registry: url },
				},
			},
			'@other:registry=https://scoped.example/\n',
		);
		expect({ code: r.code, published: r.published, asked }).toStrictEqual({
			code: 1,
			published: '',
			asked: [],
		});
		expect(r.err).toStartWith('@other/b: "publishConfig.registry" is ');
	});

	test('a private package with a foreign scope registry does not interfere: code 0, npm is called only for the public one', async () => {
		status = 200;
		const r = await publish(
			{
				'packages/b/package.json': {
					name: '@other/b',
					version: '1.0.0',
					private: true,
					publishConfig: { registry: url },
				},
			},
			'@other:registry=https://scoped.example/\n',
		);
		expect({ code: r.code, err: r.err, published: r.published }).toStrictEqual({
			code: 0,
			err: '',
			published: '["publish","from input"]\n',
		});
	});

	test('npm publish without npm flags; the registry and tarball are publishConfig.registry with the token', async () => {
		status = 200;
		const r = await publish();
		expect({ code: r.code, err: r.err }).toStrictEqual({ code: 0, err: '' });
		// The npm environment is what came with the command, not the test process environment.
		expect(r.published).toBe('["publish","from input"]\n');
		expect(asked).toStrictEqual([
			'GET /own/@acme%2fa Bearer secret',
			'GET /own/@acme%2fa Bearer secret',
			'HEAD /own/a.tgz Bearer secret',
		]);
	});

	test.each([401, 403])(
		'the registry answers %d to "already published": code 1 with the package name, npm publish is not called',
		async (code) => {
			status = code;
			const r = await publish();
			expect({ code: r.code, err: r.err, published: r.published }).toStrictEqual({
				code: 1,
				err: `@acme/a: the registry refused the token (${code})`,
				published: '',
			});
		},
	);
});

// Launched as a process: shebang and exec bit, a link as from node_modules/.bin, the handover to Bun from under node.
describe('keepcanon entry point', () => {
	const NODE = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).stdout.trim();
	const engine = JSON.parse(
		readFileSync(join(ROOT, 'packages', 'engine', 'package.json'), 'utf8'),
	) as {
		name: string;
		version: string;
		bin: Record<string, string>;
		dependencies: Record<string, string>;
	};

	test('the package bin names the entry point', () => {
		expect(engine.bin).toStrictEqual({ keepcanon: 'src/author-bin.mjs' });
	});

	test('through a link from another directory: name and version from the engine package.json', () => {
		const link = join(mkdtempSync(join(tmpdir(), 'stack-bin-link-')), 'keepcanon');
		symlinkSync(BIN, link);
		const r = spawnSync(link, ['--version'], {
			cwd: dirname(link),
			env: testEnv(),
			encoding: 'utf8',
		});
		expect({ code: r.status, out: r.stdout, err: r.stderr }).toStrictEqual({
			code: 0,
			out: `${engine.name} ${engine.version}\n`,
			err: '',
		});
	}, 20_000);

	// The engine itself has no scope: what keeps a canon out of the scope of its dependencies is their names, and the
	// process has to hand them to `create` from its own package.json.
	test('create refuses the scope of a dependency of this engine for another registry', () => {
		const dependency = Object.keys(engine.dependencies).find((name) => name.startsWith('@')) ?? '';
		const scope = dependency.slice(0, dependency.indexOf('/'));
		const cwd = mkdtempSync(join(tmpdir(), 'stack-scope-'));
		const flags = ['--package', `${scope}/canon`, '--command', 'acme', '--repo', 'acme/canon'];
		const r = spawnSync(BIN, ['create', 'new', ...flags, '--registry', 'npm.example.com'], {
			cwd,
			env: testEnv(),
			encoding: 'utf8',
		});
		expect({ code: r.status, err: r.stderr, written: readdirSync(cwd) }).toStrictEqual({
			code: 2,
			err: `--registry cannot take ${scope}: a dependency of the engine, ${dependency}, is on npm in that scope, and consumers would look for it in npm.example.com\n`,
			written: [],
		});
	}, 20_000);

	test('bun is not on PATH: a line with the command name and code 2', () => {
		const dir = mkdtempSync(join(tmpdir(), 'stack-bare-'));
		symlinkSync(NODE, join(dir, 'node'));
		const r = spawnSync(NODE, [BIN, '--version'], {
			env: testEnv({ PATH: dir }),
			encoding: 'utf8',
		});
		expect({ code: r.status, out: r.stdout, err: r.stderr }).toStrictEqual({
			code: 2,
			out: '',
			err: 'keepcanon needs Bun on PATH, and it is not there. Install it: https://bun.sh/docs/installation\n',
		});
	}, 20_000);
});
