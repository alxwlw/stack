import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { BARE, gitRepo, isolateGitConfig, repoDir, runStack } from './testkit.ts';
import { ACME_CANON } from './testkit-acme.ts';

// Команды на каталоге: функция команды на подставных портах, файлы пишет настоящий код. Окружение —
// только то, что тест передал; процесс cli.mjs не запускается (сквозной набор — cli.test.ts).
const TOKEN_ENV = { GH_TOKEN: 'secret-token', STACK_APP_SLUG: 'acme-bot' };
const WEB_REPO = { ...BARE, '.acme.jsonc': '{ "profile": "web" }' };

test('init создаёт конфигурацию, повторный init — код 2', async () => {
	const dir = repoDir(BARE);
	expect((await runStack(['init', '--profile', 'web'], dir, { canon: ACME_CANON })).code).toBe(0);
	expect((await runStack(['init', '--profile', 'web'], dir, { canon: ACME_CANON })).code).toBe(2);
});

test('check без .acme.jsonc — код 2 с подсказкой', async () => {
	const dir = repoDir(BARE);
	const r = await runStack(['check'], dir, { canon: ACME_CANON });
	expect(r.code).toBe(2);
	expect(r.err).toContain('acme init');
});

test('sync-pr --base без значения — код 2, сообщение parseArgs, файлы не тронуты', async () => {
	const dir = repoDir({ '.acme.jsonc': '{ "profile": "web" }' });
	// --repo после --base даёт «argument is ambiguous»: parseArgs читает его как значение флага.
	const r = await runStack(['sync-pr', '--base', '--repo', dir], dir, {
		env: TOKEN_ENV,
		canon: ACME_CANON,
	});
	expect(r.code).toBe(2);
	expect(r.err).toContain("Option '--base' argument is ambiguous");
	expect(readdirSync(dir)).toEqual(['.acme.jsonc']);
});

describe('sync-pr на подставных портах', () => {
	let restore: () => void;
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => restore());

	test('окружение задано, нет .acme.jsonc — код 2 из sync, не из проверки окружения', async () => {
		const r = await runStack(['sync-pr'], repoDir(BARE), { env: TOKEN_ENV, canon: ACME_CANON });
		expect(r.code).toBe(2);
		expect(r.err).not.toContain('sync-pr needs');
		expect(r.err).toContain('acme init');
	});

	test('proto не найден — код 127 в сообщении шага', async () => {
		// Порт процессов отвечает 127 на `proto install`; строка «sync-pr: proto: …» — дело adapter,
		// её держит sync-pr-port.test.ts («команды нет на PATH»).
		const r = await runStack(['sync-pr', '--no-install'], repoDir(WEB_REPO), {
			env: TOKEN_ENV,
			ports: { run: (cmd) => (cmd === 'proto' ? 127 : 0) },
			canon: ACME_CANON,
		});
		expect(r.code).toBe(1);
		expect(r.err).toContain('`proto install` exited with 127');
	});

	test('--no-install: pnpm не зовётся', async () => {
		const { dir } = gitRepo(WEB_REPO);
		const r = await runStack(['sync-pr', '--no-install'], dir, {
			env: TOKEN_ENV,
			canon: ACME_CANON,
		});
		expect(r.code, r.err).toBe(0);
		expect(r.journal).toContain('proto install');
		expect(
			r.journal.filter((l) => l.startsWith('pnpm install') || l.startsWith('pnpm dedupe')),
		).toStrictEqual([]);
	});
});

test('init без --profile — код 2', async () => {
	const dir = repoDir(BARE);
	const r = await runStack(['init'], dir, { canon: ACME_CANON });
	expect(r.code).toBe(2);
	expect(r.err).toContain('--profile');
	expect(existsSync(join(dir, '.acme.jsonc'))).toBe(false);
});

test('init с недопустимым --profile — код 2, файл не создан', async () => {
	const dir = repoDir(BARE);
	const r = await runStack(['init', '--profile', 'банан'], dir, { canon: ACME_CANON });
	expect(r.code).toBe(2);
	expect(r.err).toContain('банан');
	expect(existsSync(join(dir, '.acme.jsonc'))).toBe(false);
});

test('.acme.jsonc с синтаксической ошибкой — check и sync код 2', async () => {
	const dir = repoDir(BARE);
	writeFileSync(join(dir, '.acme.jsonc'), '{ nope');
	const checked = await runStack(['check'], dir, { canon: ACME_CANON });
	expect(checked.code).toBe(2);
	expect(checked.err).toContain('JSONC');
	expect((await runStack(['sync'], dir, { canon: ACME_CANON })).code).toBe(2);
});

test('.acme.jsonc с неизвестным ключом — check и sync код 2, одна строка, sync ничего не пишет', async () => {
	const dir = repoDir(BARE);
	writeFileSync(join(dir, '.acme.jsonc'), '{ "profile": "web", "wiht": ["libs"] }');
	const checked = await runStack(['check'], dir, { canon: ACME_CANON });
	expect(checked.code).toBe(2);
	expect(checked.err).toContain('unknown key "wiht"');
	expect(checked.err.trim().split('\n')).toHaveLength(1);
	expect((await runStack(['sync'], dir, { canon: ACME_CANON })).code).toBe(2);
	expect(existsSync(join(dir, '.editorconfig'))).toBe(false);
});

test('неизвестный флаг — код 2, без необработанного исключения', async () => {
	const dir = repoDir(BARE);
	const r = await runStack(['sync', '--bogus'], dir, { canon: ACME_CANON });
	expect(r.code).toBe(2);
	expect(r.err).toContain('bogus');
	// В процессе — «строка ошибки одна и без пути»: стектрейс с cli.mjs здесь невозможен, утверждение держит форму.
	expect(r.err).not.toContain('cli.mjs');
});

test('init с несуществующим --repo — код 2, без стектрейса', async () => {
	const missing = join(repoDir(BARE), 'nope');
	const r = await runStack(['init', '--profile', 'web', '--repo', missing], repoDir(BARE), {
		canon: ACME_CANON,
	});
	expect(r.code).toBe(2);
	expect(r.err).toBe(`--repo does not exist: ${missing}\n`);
	expect(r.err).not.toContain('cli.mjs');
	expect(r.err).not.toContain('ENOENT');
});

test('sync с исключением на файл: файл не тронут, строка allowed, check — код 0', async () => {
	const dir = repoDir(BARE);
	writeFileSync(
		join(dir, '.acme.jsonc'),
		'{ "profile": "web", "with": [], "exceptions": [{ "file": ".editorconfig", "reason": "свой отступ" }] }',
	);
	writeFileSync(join(dir, '.editorconfig'), 'свой\n');
	const synced = await runStack(['sync'], dir, { canon: ACME_CANON });
	expect(synced.code).toBe(0);
	expect(synced.out).not.toContain('updated .editorconfig');
	expect(synced.err).toContain('allowed (свой отступ): .editorconfig');
	expect(readFileSync(join(dir, '.editorconfig'), 'utf8')).toBe('свой\n');
	expect((await runStack(['check'], dir, { canon: ACME_CANON })).code).toBe(0);
});

test('check и sync с опечаткой в with — код 2, ошибка называет группу', async () => {
	const dir = repoDir(BARE);
	writeFileSync(join(dir, '.acme.jsonc'), '{ "profile": "web", "with": ["moon-task"] }');
	for (const command of ['check', 'sync']) {
		const r = await runStack([command], dir, { canon: ACME_CANON });
		expect(r.code).toBe(2);
		expect(r.err).toContain('unknown group "moon-task"');
		expect(r.err).not.toContain('cli.mjs');
	}
});

test('init с неизвестной --with — код 2, файл не создан', async () => {
	const dir = repoDir(BARE);
	const r = await runStack(['init', '--profile', 'web', '--with', 'moon-task'], dir, {
		canon: ACME_CANON,
	});
	expect(r.code).toBe(2);
	expect(existsSync(join(dir, '.acme.jsonc'))).toBe(false);
});

describe('peers-baseline на подставных портах', () => {
	test('peers-baseline без .acme.jsonc — код 2 с подсказкой acme init', async () => {
		const r = await runStack(['peers-baseline'], repoDir(BARE), { canon: ACME_CANON });
		expect(r.code).toBe(2);
		expect(r.err).toContain('acme init');
	});
});

test('init и check отвергают опечатку в with одной и той же строкой', async () => {
	const initDir = repoDir(BARE);
	const init = await runStack(['init', '--profile', 'web', '--with', 'typo'], initDir, {
		canon: ACME_CANON,
	});
	const checkDir = repoDir(BARE);
	writeFileSync(join(checkDir, '.acme.jsonc'), '{ "profile": "web", "with": ["typo"] }');
	const check = await runStack(['check'], checkDir, { canon: ACME_CANON });
	expect(init.code).toBe(2);
	expect(check.code).toBe(2);
	const line = (err: string) => err.split('\n').find((l) => l.includes('unknown group'));
	expect(line(init.err)).toContain('unknown group "typo" in "with", expected one of: ');
	expect(line(init.err)).toBe(line(check.err));
});
