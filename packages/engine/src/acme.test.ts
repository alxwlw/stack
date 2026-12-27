import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, expect, test } from 'bun:test';

import { readCanonSource } from './canon.ts';
import { readCanonPackage } from './canon-package.ts';
import { COMMANDS, type ExitCode } from './command.ts';
import type { PeersReader } from './peers.ts';
import { peersBaseline } from './peers-baseline.ts';
import {
	git,
	gitRepo,
	isolateGitConfig,
	nonLatin,
	PR_URL,
	repoDir,
	runStack,
	runSyncPr,
	served,
	testCanon,
} from './testkit.ts';
import { ACME_CANON, ACME_ROOT, ENGINE_VERSION, runAcme, writeAcmeCanon } from './testkit-acme.ts';
import { ACME_FILES, ACME_SETTINGS, ACME_WITH_PRESET } from './testkit-sources.ts';

const TOKEN_ENV = { GH_TOKEN: 'secret-token', STACK_APP_SLUG: 'acme-bot' };

let restore: () => void;
beforeAll(() => {
	restore = isolateGitConfig();
});
afterAll(() => restore());

// Пути временных каталогов теста (repoDir даёт префикс stack-) заменяются до поиска.
function ownerNames(text: string, dirs: string[]): string[] {
	let t = text;
	for (const d of [...dirs, ACME_ROOT]) t = t.replaceAll(d, '<tmp>');
	return t.match(/alxwlw|\.stack\.jsonc|\bstack\b/g) ?? [];
}

// Все файлы каталога вне .git, рекурсивно.
function filesOf(dir: string, sub = ''): string[] {
	return readdirSync(join(dir, sub), { withFileTypes: true }).flatMap((e) => {
		const rel = join(sub, e.name);
		if (e.isDirectory()) return e.name === '.git' ? [] : filesOf(dir, rel);
		return [rel];
	});
}

test('канон acme: init → sync → check через свой вход, с группой repo-rules', () => {
	const { dir } = gitRepo({ 'package.json': '{ "name": "app" }\n' });
	const outputs: string[] = [];
	// Результат запуска попадает в сводку для проверки имён владельца; сам запуск — прямой вызов runAcme.
	const keep = <R extends { out: string; err: string }>(r: R): R => {
		outputs.push(r.out, r.err);
		return r;
	};

	const init = keep(runAcme(['init', '--profile', 'web', '--with', 'repo-rules'], dir));
	expect(init.code, init.err).toBe(0);
	expect(existsSync(join(dir, '.acme.jsonc'))).toBe(true);
	expect(existsSync(join(dir, '.stack.jsonc'))).toBe(false);
	const config = readFileSync(join(dir, '.acme.jsonc'), 'utf8');
	expect(config).toContain('"$schema": "./node_modules/@acme/canon/schema.json"');
	expect(config).toContain('"profile": "web"');
	expect(config).toContain('"repo-rules"');

	const drift = keep(runAcme(['check'], dir));
	expect(drift.code).toBe(1);
	expect(drift.err).toContain('acme sync');

	const sync = keep(runAcme(['sync'], dir));
	expect(sync.code, sync.err).toBe(0);
	const editorconfig = ACME_FILES.find((f) => f.dest === '.editorconfig');
	expect(readFileSync(join(dir, '.editorconfig'), 'utf8')).toBe(
		editorconfig?.content ?? 'нет записи .editorconfig',
	);
	expect(existsSync(join(dir, '.oxlintrc.json'))).toBe(true);

	git(dir, 'add', '-A');
	git(dir, 'commit', '-m', 'canon');
	git(dir, 'push', 'origin', 'main');
	const baseline = keep(runAcme(['repo-rules', 'baseline', '--init'], dir));
	expect(baseline.code, baseline.err).toBe(0);
	git(dir, 'add', '-A');
	git(dir, 'commit', '-m', 'baseline');

	const clean = keep(runAcme(['check'], dir));
	expect(clean.code, clean.err).toBe(0);
	expect(clean.out).toContain('canon: no drift');

	writeFileSync(join(dir, 'a.test.ts'), "test.only('x', () => {});\n");
	git(dir, 'add', '-A');
	git(dir, 'commit', '-m', 'only');
	const violation = keep(runAcme(['check'], dir));
	expect(violation.code).toBe(1);
	expect(violation.err).toContain('repo-rules-violation');
	expect(violation.err).toContain('acme sync does not fix these');

	const first = keep(runAcme(['check', 'repo-rules'], dir));
	expect(first.code).toBe(2);
	expect(first.err).toContain(
		'repo-rules takes its own arguments and must come first: acme repo-rules [-C <dir>] <command>',
	);

	const texts = [...outputs, ...filesOf(dir).map((f) => readFileSync(join(dir, f), 'utf8'))];
	expect(ownerNames(texts.join('\n'), [dir])).toStrictEqual([]);
	expect(nonLatin(texts.join('\n'))).toStrictEqual([]);
});

test('канон acme: --version через вход — версия канона и версия package.json движка', () => {
	const r = runAcme(['--version'], repoDir({}));
	expect(r).toStrictEqual({
		code: 0,
		out: `@acme/canon 3.0.0 (engine ${ENGINE_VERSION})\n`,
		err: '',
	});
});

test('канон acme: sync-pr на подставных портах — тексты и свои пакеты из канона acme', async () => {
	const { dir } = gitRepo({
		'.acme.jsonc': '{ "profile": "web" }\n',
		// Хук владельца лежит рядом и не запускается: имя скрипта идёт из команды канона.
		'package.json':
			'{ "name": "app", "scripts": { "acme:post-sync": "true", "stack:post-sync": "true" } }\n',
	});
	const r = await runStack(['sync-pr'], dir, { env: TOKEN_ENV, canon: ACME_CANON });
	expect(r.code, r.err).toBe(0);
	expect(r.github.created).toHaveLength(1);
	const pr = r.github.created[0];
	expect(pr?.head).toBe('acme/v3.0.0');
	expect(r.out).toContain('pushed acme/v3.0.0\n');
	expect(r.journal.filter((l) => l.startsWith('pnpm run '))).toStrictEqual([
		'pnpm run acme:post-sync|VERSION=3.0.0',
	]);
	expect(pr?.title).toBe('chore: acme canon 3.0.0');
	expect(pr?.body.startsWith('Canon 3.0.0 applied.\n')).toBe(true);
	const polled = r.journal.filter((l) => l.startsWith('served '));
	expect(polled).toStrictEqual(['served @acme/utils@3.0.0', 'served acme-engine@3.0.0']);
	expect(polled).toHaveLength(2);
	expect(ownerNames([r.out, r.err, pr?.title, pr?.body].join('\n'), [dir])).toStrictEqual([]);
	expect(r.out).toContain(PR_URL);
	const files = filesOf(dir).map((f) => readFileSync(join(dir, f), 'utf8'));
	expect(nonLatin([r.out, r.err, pr?.title, pr?.body, ...files].join('\n'))).toStrictEqual([]);
});

test('канон acme: sync-pr, реестр не видит версию, потом сбой сети — код 1, текст английский', async () => {
	const { dir } = gitRepo({
		'.acme.jsonc': '{ "profile": "web" }\n',
		'package.json': '{ "name": "app" }\n',
	});
	const source = readCanonSource(ACME_CANON);
	// Первая попытка опрашивает все свои пакеты и не видит ни одного, на второй сеть падает один раз.
	const firstAttempt = served(source).length;
	let calls = 0;
	const r = await runSyncPr(
		dir,
		{ source },
		{
			served: () => {
				if (++calls === firstAttempt + 1)
					throw new Error('getaddrinfo ENOTFOUND registry.npmjs.org');
				return 'unlisted';
			},
		},
	);
	expect(r.code).toBe(1);
	expect(calls).toBe(firstAttempt * 2);
	const err = r.err.join('\n');
	expect(err).toContain('not in the registry after 2 attempts:');
	expect(err).toContain('(getaddrinfo ENOTFOUND registry.npmjs.org)');
	expect(err).toContain('(not in the packument)');
	expect(nonLatin([...r.out, ...r.err].join('\n'))).toStrictEqual([]);
});

test('канон acme: прежний адрес пресета — check показывает, sync заменяет, check зелёный', async () => {
	const former = 'github>acme/old//renovate/canon.json5#v3';
	const preset = 'github>acme/canon//renovate/canon.json5#v3';
	// Тот же канон acme на диске, но с правилом renovate-preset и картой прежних адресов.
	const root = repoDir({});
	writeAcmeCanon(root);
	writeFileSync(
		join(root, 'canon', 'settings.json'),
		JSON.stringify({
			...ACME_WITH_PRESET,
			rules: {
				...ACME_WITH_PRESET.rules,
				'renovate-preset': { preset, moved: { [former]: preset } },
			},
		}),
	);
	const canon = readCanonPackage(root);
	const { dir } = gitRepo({ 'package.json': '{ "name": "app" }\n' });
	const run = (...args: string[]) => runStack(args, dir, { canon });
	const init = await run('init', '--profile', 'web');
	expect(init.code, init.err).toBe(0);
	const seeded = await run('sync');
	expect(seeded.code, seeded.err).toBe(0);
	writeFileSync(join(dir, 'renovate.json5'), `{ extends: ['${former}'] }\n`);

	const drift = await run('check');
	expect(drift.code).toBe(1);
	expect(drift.err).toContain(`former address of a canon preset: "${former}" → "${preset}"`);
	expect(drift.err).toContain('1 finding(s). Fix with: acme sync');
	const sync = await run('sync');
	expect(sync.code, sync.err).toBe(0);
	expect(sync.out).toContain(`renovate.json5: ${former} → ${preset}`);
	expect(readFileSync(join(dir, 'renovate.json5'), 'utf8')).toBe(`{ extends: ['${preset}'] }\n`);
	const again = await run('sync');
	expect(again.out).toContain('canon already up to date');
	const clean = await run('check');
	expect(clean.code, clean.err).toBe(0);
	const texts = [drift, sync, again, clean].flatMap((r) => [r.out, r.err]).join('\n');
	expect(nonLatin(texts)).toStrictEqual([]);
});

test('канон acme: справка и ошибки использования и конфига — английские', async () => {
	const empty = repoDir({});
	const broken = repoDir({ '.acme.jsonc': '{ "profile": \n' });
	const runs: [args: string[], dir: string, code: number][] = [
		[['--help'], empty, 0],
		...Object.keys(COMMANDS).map((c): [string[], string, number] => [[c, '--help'], empty, 0]),
		[['nope'], empty, 2],
		[['check', '--nope'], empty, 2],
		[['init', '--profile', 'nope'], empty, 2],
		[['check'], empty, 2],
		[['check'], broken, 2],
	];
	for (const [args, dir, code] of runs) {
		const r = await runStack(args, dir, { canon: ACME_CANON });
		const text = r.out + r.err;
		expect(r.code, `${args.join(' ')}: ${text}`).toBe(code as ExitCode);
		expect(text, args.join(' ')).not.toBe('');
		expect(nonLatin(text), args.join(' ')).toStrictEqual([]);
	}
});

test('nonLatin: буквы вне латиницы, знаки и латиница с диакритикой — не они', () => {
	expect(nonLatin('abc — → é')).toStrictEqual([]);
	expect(nonLatin('aж')).toStrictEqual(['ж']);
	expect(nonLatin('жaя')).toStrictEqual(['ж', 'я']);
});

test('канон acme без группы peers: peers-baseline говорит о каноне, drop-fixed молчит', async () => {
	const dir = repoDir({ '.acme.jsonc': '{ "profile": "web" }\n' });
	const init = await runStack(['peers-baseline', '--init'], dir, { canon: ACME_CANON });
	expect(init.code).toBe(2);
	expect(init.err).toBe(
		'peers-baseline is not available: the canon does not offer the "peers" group\n',
	);
	// drop-fixed — режим sync-pr, флага у команды нет: его зовёт функция напрямую, как sync-pr.
	const read: PeersReader = () => {
		throw new Error('pnpm не должен вызываться');
	};
	const canon = testCanon({ settings: ACME_SETTINGS });
	expect(peersBaseline(dir, canon, 'drop-fixed', read)).toStrictEqual({
		code: 0,
		out: [],
		err: [],
	});
});
