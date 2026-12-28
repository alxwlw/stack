// Команда автора канона stack-engine: справка, аргументы, пакет канона и выбор реестра — функцией runAuthor на
// временных деревьях; вход процессом — только то, что делают node, shebang и PATH.
import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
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
// Имя и версия подставные: команда берёт их из входа, а не из своего текста.
const ENGINE = { name: '@acme/engine', version: '7.8.9' };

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

const GENERAL_HELP = `Usage: stack-engine <command> [options]

Creates a canon repository and releases it. Every command but create runs from its root.

Commands:
  create        write the repository of a new canon
  version       write one version into every package
  sync-version  carry the version of the packages into the rest
  check-tag     refuse a tag that disagrees with a package
  publish       publish the packages and wait for the registry
  rollout       dispatch the sync workflow to every consumer
  schema        write schema.json of the canon package

Options:
  -h, --help  show this help; "stack-engine <command> --help" describes a command
  --version   print the name and the version of the engine`;

// Конец справки команды: флаги и коды выхода.
const tail = (...exits: string[]) =>
	`\n\nOptions:\n  -h, --help  show this help\n\nExit codes:\n${exits.map((e, code) => `  ${code}  ${e}`).join('\n')}`;
const WRITTEN = ['the versions are written', 'the version could not be written', 'usage error'];

describe('справка и аргументы', () => {
	const COMMANDS = [
		'create',
		'version',
		'sync-version',
		'check-tag',
		'publish',
		'rollout',
		'schema',
	];

	test.each([['--help'], ['-h']])('%s — общая справка в stdout, код 0', async (flag) => {
		const r = await run([flag]);
		expect({ code: r.code, err: r.err }).toStrictEqual({ code: 0, err: '' });
		expect(r.out).toBe(GENERAL_HELP);
	});

	test('без аргументов — та же справка в stderr, код 2', async () => {
		const r = await run([]);
		expect({ code: r.code, out: r.out }).toStrictEqual({ code: 2, out: '' });
		expect(r.err).toBe((await run(['--help'])).out);
	});

	test('publish --help — справка команды в stdout, код 0, реестр и дерево не читаются', async () => {
		const r = await run(['publish', '--help']);
		expect({ code: r.code, err: r.err }).toStrictEqual({ code: 0, err: '' });
		expect(r.out).toStartWith('Usage: stack-engine publish\n\nPublishes every package of');
		expect(r.out).toContain('publishConfig.registry');
		// Справка перенесена по ширине, поэтому переносы склеиваются.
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
	])('справка %s: вызов, описание и коды выхода', async (name, usageLine, exits) => {
		const { out } = await run([name, '-h']);
		expect(out).toStartWith(`Usage: stack-engine ${usageLine}\n\n`);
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
	])('справка %s: вызов, флаг и коды выхода', async (name, usageLine, flag, exits) => {
		const { out } = await run([name, '-h']);
		expect(out).toStartWith(`Usage: stack-engine ${usageLine}\n\n`);
		expect(out).toContain(`\nOptions:\n  ${flag}\n  -h, --help  show this help\n`);
		expect(out).toEndWith(
			`\n\nExit codes:\n${exits.map((e, code) => `  ${code}  ${e}`).join('\n')}`,
		);
	});

	test('справка create: обязательные флаги без скобок, реестр — в скобках', async () => {
		const { out } = await run(['create', '-h']);
		expect(out).toStartWith(
			'Usage: stack-engine create <dir> --package <name> --command <name> --repo <owner/name> [--registry <host>]\n\nWrites a repository with a small canon in packages/canon,',
		);
		expect(out).toContain('\n  --repo <owner/name>  GitHub repository the canon will live in');
		expect(out).toContain('The directory must be new or empty.');
		expect(out).toEndWith(
			'\n\nExit codes:\n  0  the files are written\n  1  a file could not be written\n  2  usage error',
		);
	});

	test('справка rollout называет файл workflow, переменные окружения и запрет --list в Actions', async () => {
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

	test('неизвестная команда — код 2 со списком команд', async () => {
		expect(await run(['nope'])).toStrictEqual({
			code: 2,
			out: '',
			err: `unknown command "nope". Available: ${COMMANDS.join(', ')}`,
		});
	});

	test.each<[string[], string]>([
		[['publish', '--bogus'], "Unknown option '--bogus'. See stack-engine publish --help"],
		[['--bogus'], "Unknown option '--bogus'. See stack-engine --help"],
		[['version'], 'version needs <X.Y.Z>. See stack-engine version --help'],
		[['create', '--repo', 'a/b'], 'create needs <dir>. See stack-engine create --help'],
		[['check-tag'], 'check-tag needs <tag>. See stack-engine check-tag --help'],
		[['check-tag', ''], 'check-tag needs <tag>. See stack-engine check-tag --help'],
		[['version', ''], 'version needs <X.Y.Z>. See stack-engine version --help'],
		[['publish', 'dry-run'], 'unexpected argument "dry-run". See stack-engine publish --help'],
		[['version', '1.2.3', '4.5.6'], 'unexpected argument "4.5.6". See stack-engine version --help'],
		[
			['publish'],
			'publish needs NPM, the absolute path to the npm CLI, in the environment. See stack-engine publish --help',
		],
	])('%j — код 2 и одна строка', async (argv, err) => {
		expect(await run(argv)).toStrictEqual({ code: 2, out: '', err });
	});

	test('--version — имя и версия движка из входа', async () => {
		expect(await run(['--version'])).toStrictEqual({
			code: 0,
			out: '@acme/engine 7.8.9',
			err: '',
		});
	});

	// Механизм для команд с флагами: своя запись на время теста.
	describe('команда с флагами', () => {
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

		test('значение флага не принимается за команду, флаги доходят до команды', async () => {
			expect((await run(['--to', 'x', 'probe', '--list'])).code).toBe(1);
			expect(seen).toStrictEqual([{ to: 'x', list: true }]);
		});

		test('справка называет флаг со значением и без', async () => {
			const r = await run(['probe', '--help']);
			expect(r.out).toStartWith('Usage: stack-engine probe [--list] [--to <dir>]\n');
			expect(r.out).toContain('--list      only list\n');
		});

		test('флаг чужой команды — Unknown option', async () => {
			const r = await run(['publish', '--list']);
			expect(r.err).toBe("Unknown option '--list'. See stack-engine publish --help");
		});
	});
});

// Подставной npm CLI: пишет в журнал аргументы и метку из окружения, которое ему дали.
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

describe('команды на дереве репозитория', () => {
	test.each([[['publish']], [['sync-version']]])(
		'%j, когда все пакеты private: код 1 и «нечего публиковать»',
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

	test('check-tag: своя версия — код 0, чужая — код 1', async () => {
		const root = repo();
		expect(await run(['check-tag', 'v1.0.0'], root)).toStrictEqual({ code: 0, out: '', err: '' });
		expect(await run(['check-tag', 'v2.0.0'], root)).toStrictEqual({
			code: 1,
			out: '',
			err: 'tag v2.0.0; package versions: lib=1.0.0',
		});
	});

	test('sync-version: версия манифестов доходит до каталога пакета канона, код 0', async () => {
		const root = tree(canonFiles('canon', { dev: { '@acme/canon': '0.9.0' } }));
		expect(await run(['sync-version'], root)).toStrictEqual({ code: 0, out: '', err: '' });
		expect(
			JSON.parse(readFileSync(join(root, 'packages/canon/canon/catalogs.json'), 'utf8')),
		).toStrictEqual({ dev: { '@acme/canon': '1.0.0' } });
	});
});

describe('пакет канона', () => {
	// Два пакета канона одной версии; NPM пишет в журнал каждый свой вызов.
	test.each([[['check-tag', 'v1.0.0']], [['publish']]])(
		'два пакета канона: %j — код 1 с обоими каталогами, npm не зовётся',
		async (argv) => {
			const root = tree({ ...canonFiles('b'), ...canonFiles('a') });
			const npm = loggingNpm(root);
			// Реестр — закрытый порт: дойди команда до публикации, она не уйдёт наружу.
			const npmrc = join(root, 'npmrc');
			writeFileSync(npmrc, 'registry=http://127.0.0.1:1/\n');
			expect(
				await run(argv, root, testEnv({ NPM: npm.cli, NPM_CONFIG_USERCONFIG: npmrc })),
			).toStrictEqual({ code: 1, out: '', err: 'two canon packages: packages/a, packages/b' });
			expect(npm.calls()).toBe('');
		},
	);

	test('canonPackageDir: каталог с canon/settings.json и команда из него', () => {
		const root = tree({ ...canonFiles('canon'), 'packages/lib/package.json': {} });
		expect(canonPackageDir(root)).toStrictEqual({ dir: 'canon', command: 'acme' });
	});

	test.each([
		['пакетов канона нет', { 'packages/lib/package.json': {} }],
		['каталога packages нет', {}],
	])('canonPackageDir: %s — undefined', (_name, files) => {
		expect(canonPackageDir(tree(files))).toBeUndefined();
	});

	test.each<[string, unknown]>([
		['не имя команды', { command: 'Acme Tool' }],
		['не строка', { command: 7 }],
		['нет', {}],
	])('canonPackageDir: команда в settings.json %s — ошибка с путём', (_name, content) => {
		const root = tree({ 'packages/canon/canon/settings.json': content });
		expect(() => canonPackageDir(root)).toThrow(
			'packages/canon/canon/settings.json: "command" is not a command name',
		);
	});

	test('два пакета канона — код 1 с обоими каталогами, ничего не записано', async () => {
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

	test('версия ставится записям каталога с именами пакетов репозитория, чужие того же scope не трогаются', async () => {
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

	test('без пакета канона версия ставится пакетам, шаг каталогов пропущен', async () => {
		const root = tree({ 'packages/lib/package.json': { name: '@acme/lib', version: '1.0.0' } });
		expect(await run(['version', '2.0.0'], root)).toStrictEqual({ code: 0, out: '', err: '' });
		expect(releasePackages(root).map((p) => p.version)).toStrictEqual(['2.0.0']);
	});
});

const pkg = { dir: 'a', name: '@acme/a', version: '1.0.0', published: true, needs: [] };

describe('реестр пакета', () => {
	test('publishArgs: npm — provenance и public, свой реестр — без них', () => {
		expect(publishArgs(pkg)).toStrictEqual(['publish', '--provenance', '--access', 'public']);
		expect(publishArgs({ ...pkg, registry: 'https://r.example' })).toStrictEqual(['publish']);
	});

	test('publishConfig.registry читается из манифеста, без него поля нет', () => {
		const root = tree({
			'packages/a/package.json': { publishConfig: { registry: 'https://r.example' } },
			'packages/b/package.json': { publishConfig: { access: 'public' } },
		});
		const [a, b] = releasePackages(root);
		expect(a?.registry).toBe('https://r.example');
		expect(b).not.toHaveProperty('registry');
	});

	test.each<[string, unknown]>([
		['пустая строка', ''],
		['не адрес', 'r.example'],
		['число', 7],
		['null', null],
		['массив с адресом', ['https://r.example']],
	])('publishConfig.registry — %s: ошибка, а не публикация в npm', (_name, registry) => {
		const root = tree({ 'packages/a/package.json': { publishConfig: { registry } } });
		expect(() => releasePackages(root)).toThrow(
			'packages/a/package.json: "publishConfig.registry" must be an http(s) URL',
		);
	});

	const npmrc = parseNpmrc(
		'@acme:registry=https://scoped.example/\n//own.example/:_authToken=t\n',
		{},
	);

	test('publishTargets: свой реестр пакета с токеном, без него — по npmrc', () => {
		const own = { ...pkg, dir: 'b', name: 'b', registry: 'https://own.example/' };
		const targets = publishTargets([pkg, own], npmrc);
		expect(targets('b')).toStrictEqual({ url: 'https://own.example', token: 't' });
		expect(targets('@acme/a')).toStrictEqual({ url: 'https://scoped.example' });
	});

	test('publishTargets: scope в npmrc ведёт в другой реестр — ошибка с обоими адресами', () => {
		const targets = publishTargets([{ ...pkg, registry: 'https://own.example' }], npmrc);
		expect(() => targets('@acme/a')).toThrow(
			'@acme/a: "publishConfig.registry" is https://own.example, but the npmrc of the job gives its scope https://scoped.example, and npm would publish there',
		);
	});

	test('publishTargets: scope в npmrc ведёт туда же — тот же реестр', () => {
		const targets = publishTargets([{ ...pkg, registry: 'https://scoped.example' }], npmrc);
		expect(targets('@acme/a')).toStrictEqual({ url: 'https://scoped.example' });
	});
});

// publish целиком против своего реестра на loopback: npm подставной и только пишет argv, реестр показывает версию
// после его вызова. Чужой запрос на порт (не под /own/) получает 404 и не записывается.
describe('publish в свой реестр', () => {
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
			testEnv({ NPM: npm.cli, NPM_CONFIG_USERCONFIG: npmrc, ACME_MARK: 'из входа' }),
		);
		return { ...r, published: npm.calls() };
	}

	test('scope второго пакета ведёт в другой реестр: код 1 до первого вызова npm', async () => {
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

	test('private-пакет с чужим реестром scope не мешает: код 0, npm зовётся только для публичного', async () => {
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
			published: '["publish","из входа"]\n',
		});
	});

	test('npm publish без флагов npm; реестр и архив — publishConfig.registry с токеном', async () => {
		status = 200;
		const r = await publish();
		expect({ code: r.code, err: r.err }).toStrictEqual({ code: 0, err: '' });
		// Окружение npm — то, что пришло командой, а не окружение процесса теста.
		expect(r.published).toBe('["publish","из входа"]\n');
		expect(asked).toStrictEqual([
			'GET /own/@acme%2fa Bearer secret',
			'GET /own/@acme%2fa Bearer secret',
			'HEAD /own/a.tgz Bearer secret',
		]);
	});

	test.each([401, 403])(
		'реестр отвечает %d на «уже выложено»: код 1 с именем пакета, npm publish не зовётся',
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

// Вход процессом: shebang и бит исполнения, ссылка как из node_modules/.bin, передача в Bun из-под node.
describe('вход stack-engine', () => {
	const NODE = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).stdout.trim();
	const engine = JSON.parse(
		readFileSync(join(ROOT, 'packages', 'engine', 'package.json'), 'utf8'),
	) as { name: string; version: string; bin: Record<string, string> };

	test('bin пакета называет вход', () => {
		expect(engine.bin).toStrictEqual({ 'stack-engine': 'src/author-bin.mjs' });
	});

	test('через ссылку из другого каталога: имя и версия из package.json движка', () => {
		const link = join(mkdtempSync(join(tmpdir(), 'stack-bin-link-')), 'stack-engine');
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

	test('bun нет на PATH: строка с именем команды и код 2', () => {
		const dir = mkdtempSync(join(tmpdir(), 'stack-bare-'));
		symlinkSync(NODE, join(dir, 'node'));
		const r = spawnSync(NODE, [BIN, '--version'], {
			env: testEnv({ PATH: dir }),
			encoding: 'utf8',
		});
		expect({ code: r.status, out: r.stdout, err: r.stderr }).toStrictEqual({
			code: 2,
			out: '',
			err: 'stack-engine needs Bun on PATH, and it is not there. Install it: https://bun.sh/docs/installation\n',
		});
	}, 20_000);
});
