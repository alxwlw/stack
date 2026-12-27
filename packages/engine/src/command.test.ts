import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { type CommandContext, COMMANDS, PASS_THROUGH } from './command.ts';
import { commandHelp, generalHelp } from './help.ts';
import {
	BARE,
	fakeCommandPorts,
	gitRepo,
	isolateGitConfig,
	NODE_PKG,
	PR_URL,
	repoDir,
	repoRulesRun,
	runStack,
	UNMET_PEER_LOCK,
} from './testkit.ts';
import { ACME_CANON } from './testkit-acme.ts';
import { acmeSource, testSource } from './testkit-sources.ts';

const ACME_MANIFEST_JSON = ACME_CANON.manifest as Record<string, unknown>;

// Функция команды на подставных портах: argv, флаги, проводка портов, печать и коды выхода — без процесса.
describe('runCommand', () => {
	let restore: () => void;
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => restore());

	const TOKEN_ENV = { GH_TOKEN: 'secret-token', STACK_APP_SLUG: 'acme-bot' };
	const WEB = '{ "profile": "web" }';
	const AVAILABLE = 'init, sync, check, sync-pr, peers-baseline, repo-rules';
	const REPORT = repoRulesRun(0, { violations: [], stale: [], notes: [] });

	test('таблица: флаги заданы по командам', () => {
		expect(
			Object.fromEntries(Object.entries(COMMANDS).map(([name, c]) => [name, Object.keys(c.flags)])),
		).toStrictEqual({
			init: ['profile', 'with'],
			sync: [],
			check: ['base'],
			'sync-pr': ['base', 'no-install'],
			'peers-baseline': ['init', 'allow-grow'],
		});
	});

	test('неизвестная команда: код 2, список — ключи таблицы и проводник, текст прежний', async () => {
		const r = await runStack(['помой-посуду'], repoDir(BARE), { canon: ACME_CANON });
		expect([...Object.keys(COMMANDS), PASS_THROUGH].join(', ')).toBe(AVAILABLE);
		expect(r).toMatchObject({
			code: 2,
			out: '',
			err: `unknown command "помой-посуду". Available: ${AVAILABLE}\n`,
		});
	});

	test.each(['constructor', '__proto__', 'toString'])(
		'имя из прототипа объекта — неизвестная команда, не вызов: %s',
		async (name) => {
			const r = await runStack([name], repoDir(BARE), { canon: ACME_CANON });
			expect(r).toMatchObject({
				code: 2,
				out: '',
				err: `unknown command "${name}". Available: ${AVAILABLE}\n`,
			});
		},
	);

	const general = `${generalHelp(acmeSource(), COMMANDS).join('\n')}\n`;
	const of = (name: keyof typeof COMMANDS) =>
		`${commandHelp(name, COMMANDS[name], acmeSource()).join('\n')}\n`;

	test.each([[[] as string[]], [['--repo', '/nowhere']]])(
		'argv без команды (%j) — общая справка в err, код 2',
		async (argv) => {
			const r = await runStack(argv, repoDir(BARE), { canon: ACME_CANON });
			expect(r).toMatchObject({ code: 2, out: '', err: general });
		},
	);

	test.each([[['--help']], [['-h']]])('%j — общая справка в out, код 0', async (argv) => {
		const r = await runStack(argv, repoDir(BARE), { canon: ACME_CANON });
		expect(r).toMatchObject({ code: 0, out: general, err: '' });
		expect(r.out).toStartWith('Usage: acme <command> [options]\n');
	});

	test.each([
		[['check', '--help']],
		[['check', '-h']],
		[['--help', 'check']],
		[['check', '--profile', 'x', '--help']],
	])('%j — справка check в out, код 0', async (argv) => {
		const r = await runStack(argv, repoDir(BARE), { canon: ACME_CANON });
		expect(r).toMatchObject({ code: 0, out: of('check'), err: '' });
		expect(r.out).toStartWith('Usage: acme check ');
	});

	test.each<[string[], string]>([
		[['nope', '--help'], `unknown command "nope". Available: ${AVAILABLE}`],
		[[''], `unknown command "". Available: ${AVAILABLE}`],
		[['check', '--bogus'], "Unknown option '--bogus'. See acme check --help"],
		[['--bogus'], "Unknown option '--bogus'. See acme --help"],
		[['--bogus', 'check'], "Unknown option '--bogus'. See acme --help"],
		[['check', '--repo'], "Option '--repo <value>' argument missing. See acme check --help"],
		[
			['check', '--repo', '--base'],
			"Option '--repo' argument is ambiguous.\nDid you forget to specify the option argument for '--repo'?\nTo specify an option argument starting with a dash use '--repo=-XYZ'. See acme check --help",
		],
		[['sync', '--base', 'main'], "Unknown option '--base'. See acme sync --help"],
	])('%j — ошибка использования с подсказкой, код 2', async (argv, err) => {
		const r = await runStack(argv, repoDir(BARE), { canon: ACME_CANON });
		expect(r).toMatchObject({ code: 2, out: '', err: `${err}\n` });
	});

	test.each([[['--version']], [['check', '--version']], [['--version', '--help']]])(
		'%j — версии канона и движка, код 0',
		async (argv) => {
			const r = await runStack(argv, repoDir(BARE), { canon: ACME_CANON });
			expect(r).toMatchObject({ code: 0, out: '@acme/canon 3.0.0 (engine 9.9.9)\n', err: '' });
		},
	);

	test('справка не читает репозиторий: битый конфиг и --repo в никуда', async () => {
		const broken = repoDir({ '.acme.jsonc': '{ не json' });
		const init = await runStack(['init', '--help'], broken, { canon: ACME_CANON });
		expect(init).toMatchObject({ code: 0, out: of('init'), err: '', journal: [] });
		const check = await runStack(['check', '--help', '--repo', '/nowhere'], broken, {
			canon: ACME_CANON,
		});
		expect(check).toMatchObject({ code: 0, out: of('check'), err: '', journal: [] });
	});

	test.each([
		[['check', 'repo-rules']],
		[['check', 'repo-rules', '--help']],
		[['--version', 'repo-rules']],
	])('repo-rules среди позиционных — отказ с подсказкой: %j', async (argv) => {
		const r = await runStack(argv, repoDir(BARE), { canon: ACME_CANON });
		expect(r).toMatchObject({
			code: 2,
			out: '',
			err: 'repo-rules takes its own arguments and must come first: acme repo-rules [-C <dir>] <command>\n',
		});
	});

	test.each<[string, string[], string]>([
		['sync --base', ['sync', '--base', 'main'], '--base'],
		['check --no-install', ['check', '--no-install'], '--no-install'],
		['init --allow-grow', ['init', '--profile', 'web', '--allow-grow'], '--allow-grow'],
		['peers-baseline --profile', ['peers-baseline', '--profile', 'web'], '--profile'],
		['флаг до имени команды', ['--init', 'check'], '--init'],
		['рядом со своим флагом', ['sync-pr', '--base', 'main', '--init'], '--init'],
	])(
		'флаг чужой команды — код 2, строка называет флаг, команда не начала работу: %s',
		async (_name, argv, flag) => {
			const dir = repoDir({ ...BARE, 'pnpm-lock.yaml': UNMET_PEER_LOCK });
			const before = readdirSync(dir).toSorted();
			const r = await runStack(argv, dir, { env: TOKEN_ENV, canon: ACME_CANON });
			expect(r.code).toBe(2);
			expect(r.out).toBe('');
			expect(r.err).toStartWith(`Unknown option '${flag}'`);
			expect(r.journal).toStrictEqual([]);
			expect(readdirSync(dir).toSorted()).toStrictEqual(before);
		},
	);

	test('--repo до имени команды и форма --флаг=значение доходят до обработчика', async () => {
		const dir = repoDir(BARE);
		const init = await runStack(
			['--repo', dir, 'init', '--profile=web', '--with=repo-rules'],
			repoDir({}),
			{ canon: ACME_CANON },
		);
		expect(init).toMatchObject({ code: 0, out: `created ${join(dir, '.acme.jsonc')}\n`, err: '' });
		const calls: string[] = [];
		const checked = await runStack(['--base=origin/main', 'check'], dir, {
			canon: ACME_CANON,
			ports: {
				repoRules: (argv) => {
					calls.push(argv.join(' '));
					return REPORT;
				},
			},
		});
		expect(calls).toStrictEqual([
			`-C ${dir} check --json`,
			`-C ${dir} diff --json --base origin/main`,
		]);
		expect(checked.code).toBe(1); // репозиторий без sync: дрейф канона
	});

	test('sync: удержанные в err идут раньше правок в out — порядок между каналами', async () => {
		const dir = repoDir({
			...BARE,
			'.editorconfig': 'свой\n',
			'.acme.jsonc':
				'{ "profile": "web", "exceptions": [{ "file": ".editorconfig", "reason": "свой отступ" }] }',
		});
		const r = await runStack(['sync'], dir, { canon: ACME_CANON });
		expect(r.code).toBe(0);
		expect(r.lines[0]?.stream).toBe('err');
		expect(r.lines[0]?.text).toStartWith('allowed (свой отступ): .editorconfig — ');
		expect(r.lines.slice(1).every((l) => l.stream === 'out')).toBe(true);
		expect(r.lines.at(-1)).toStrictEqual({ stream: 'out', text: 'canon applied' });
	});

	test.each([
		[{}],
		[{ GH_TOKEN: '', STACK_APP_SLUG: 'acme-bot' }],
		[{ GH_TOKEN: 't', STACK_APP_SLUG: '' }],
	])(
		'sync-pr без GH_TOKEN или STACK_APP_SLUG (%j) — код 2 до sync, порты не вызваны',
		async (env) => {
			const dir = repoDir({ '.acme.jsonc': WEB });
			const r = await runStack(['sync-pr'], dir, { env, canon: ACME_CANON });
			expect(r).toMatchObject({
				code: 2,
				out: '',
				err: 'sync-pr needs GH_TOKEN and STACK_APP_SLUG in the environment\n',
			});
			expect(r.journal).toStrictEqual([]);
			expect(readdirSync(dir)).toStrictEqual(['.acme.jsonc']);
		},
	);

	test('sync-pr: --base и --no-install доходят до syncPr, VERSION хука — версия пакета', async () => {
		const ACME_PKG = JSON.stringify({ name: 'app', scripts: { 'acme:post-sync': 'true' } });
		const { dir } = gitRepo({ '.acme.jsonc': WEB, 'package.json': ACME_PKG });
		const r = await runStack(['sync-pr', '--base', 'staging', '--no-install'], dir, {
			env: TOKEN_ENV,
			canon: ACME_CANON,
		});
		expect(r.code, r.err).toBe(0);
		expect(r.journal).toContain(`github ${dir}`);
		expect(r.journal).toContain('proto install');
		expect(r.journal).toContain('pnpm run acme:post-sync|VERSION=3.0.0');
		expect(
			r.journal.filter((l) => l.startsWith('pnpm install') || l.startsWith('served ')),
		).toStrictEqual([]);
		expect(r.github.created.map((pr) => pr.base)).toStrictEqual(['staging']);
		expect(r.out).toContain(`opened PR ${PR_URL}\n`);
	});

	test('sync-pr: версия — из package.json пакета канона во входе', async () => {
		const { dir } = gitRepo({ '.acme.jsonc': WEB, 'package.json': NODE_PKG });
		const r = await runStack(['sync-pr', '--base', 'staging', '--no-install'], dir, {
			env: TOKEN_ENV,
			canon: { dir: ACME_CANON.dir, manifest: { ...ACME_MANIFEST_JSON, version: '9.9.9' } },
		});
		expect(r.code, r.err).toBe(0);
		expect(r.github.created.map((pr) => pr.title)).toStrictEqual(['chore: acme canon 9.9.9']);
	});

	test('init: $schema — из имени пакета канона во входе', async () => {
		const dir = repoDir({});
		const r = await runStack(['init', '--profile', 'web'], dir, {
			canon: { dir: ACME_CANON.dir, manifest: { ...ACME_MANIFEST_JSON, name: '@acme/other' } },
		});
		expect(r.code, r.err).toBe(0);
		expect(readFileSync(join(dir, '.acme.jsonc'), 'utf8')).toContain(
			'"$schema": "./node_modules/@acme/other/schema.json"',
		);
	});

	test('peers-baseline: --init и --allow-grow вместе — код 2 до чтения конфигурации', async () => {
		const r = await runStack(['peers-baseline', '--init', '--allow-grow'], repoDir(BARE), {
			canon: ACME_CANON,
		});
		expect(r).toMatchObject({
			code: 2,
			out: '',
			err: '--init and --allow-grow do not go together\n',
		});
	});

	test.each(['sync', 'check', 'sync-pr', 'peers-baseline'])(
		'StackConfigError в %s — одна строка в err и код 2',
		async (command) => {
			const dir = repoDir({ ...BARE, '.acme.jsonc': '{ "profile": "web", "wiht": [] }' });
			const r = await runStack([command], dir, { env: TOKEN_ENV, canon: ACME_CANON });
			expect(r).toMatchObject({ code: 2, out: '' });
			expect(r.err.trimEnd().split('\n')).toHaveLength(1);
			expect(r.err).toContain('unknown key "wiht"');
		},
	);

	test('StackConfigError в init (файл уже есть) — одна строка в err и код 2', async () => {
		const dir = repoDir({ ...BARE, '.acme.jsonc': WEB });
		const r = await runStack(['init', '--profile', 'web'], dir, { canon: ACME_CANON });
		expect(r).toMatchObject({ code: 2, out: '', err: '.acme.jsonc already exists\n' });
	});

	test('команда работает на каноне из контекста, а не читает свой', async () => {
		const dir = repoDir({ '.stack.jsonc': '{ "profile": "app" }' });
		const base = testSource();
		const source = testSource({
			entries: [
				...base.entries,
				{ src: 'files/x', dest: 'x.txt', appliesTo: ['app'], content: 'X\n' },
			],
		});
		const { ports } = fakeCommandPorts();
		expect(await COMMANDS.sync.run({ repoRoot: dir, flags: {}, env: {}, ports, source })).toBe(0);
		expect(readFileSync(join(dir, 'x.txt'), 'utf8')).toBe('X\n');
		expect(existsSync(join(dir, '.editorconfig'))).toBe(false); // файл настоящего канона не пришёл
	});
});

const acmeCtx = (dir: string, flags: CommandContext['flags'] = {}) => {
	const { ports, lines } = fakeCommandPorts();
	return { ctx: { repoRoot: dir, flags, env: {}, ports, source: acmeSource() }, lines };
};

test('init называет профили канона', () => {
	const dir = repoDir({});
	expect(() => COMMANDS.init.run(acmeCtx(dir).ctx)).toThrow('--profile is required: <web|chain>');
	expect(() => COMMANDS.init.run(acmeCtx(dir, { profile: 'app' }).ctx)).toThrow(
		'unknown --profile "app", expected one of: web, chain',
	);
});

test('init создаёт файл настроек канона', () => {
	const dir = repoDir({});
	const { ctx, lines } = acmeCtx(dir, { profile: 'chain' });
	expect(COMMANDS.init.run(ctx)).toBe(0);
	expect(lines).toStrictEqual([{ stream: 'out', text: `created ${join(dir, '.acme.jsonc')}` }]);
});

test.each(['sync', 'check', 'peers-baseline'] as const)('%s ищет файл настроек канона', (name) => {
	const { ctx } = acmeCtx(repoDir({ '.stack.jsonc': '{ "profile": "app" }' }));
	expect(() => COMMANDS[name].run(ctx)).toThrow(
		'.acme.jsonc not found. Create it: acme init --profile <profile>',
	);
});

test('check: подсказка под находками называет команду канона из контекста', async () => {
	const { ctx, lines } = acmeCtx(repoDir({ '.acme.jsonc': '{ "profile": "web" }' }));
	expect(await COMMANDS.check.run(ctx)).toBe(1);
	expect(lines.at(-1)).toStrictEqual({
		stream: 'err',
		text: expect.stringContaining('acme sync'),
	});
});
