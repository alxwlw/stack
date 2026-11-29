import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, expect, test } from 'bun:test';

import type { PeersReader } from './peers.ts';
import { peersBaseline } from './peers-baseline.ts';
import {
	git,
	gitRepo,
	isolateGitConfig,
	PR_URL,
	repoDir,
	runStack,
	testCanon,
	testEnv,
} from './testkit.ts';
import { ACME_CANON, ACME_ROOT, runAcme } from './testkit-acme.ts';
import { ACME_FILES, ACME_SETTINGS } from './testkit-sources.ts';

const TOKEN_ENV = { GH_TOKEN: 'secret-token', STACK_APP_SLUG: 'acme-bot' };

let restore: () => void;
beforeAll(() => {
	restore = isolateGitConfig();
});
afterAll(() => restore());

// Пути временных каталогов теста (repoDir даёт префикс stack-) заменяются до поиска; `stack/v<версия>` — имя
// ветки sync-PR, его переименование — часть 3 программы.
function ownerNames(text: string, dirs: string[]): string[] {
	let t = text;
	for (const d of [...dirs, ACME_ROOT]) t = t.replaceAll(d, '<tmp>');
	t = t.replaceAll('pushed stack/v3.0.0', 'pushed <branch>');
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
});

test('канон acme: sync-pr на подставных портах — тексты и свои пакеты из канона acme', async () => {
	const { dir } = gitRepo({
		'.acme.jsonc': '{ "profile": "web" }\n',
		'package.json': '{ "name": "app" }\n',
	});
	const r = await runStack(['sync-pr'], dir, { env: TOKEN_ENV, canon: ACME_CANON });
	expect(r.code, r.err).toBe(0);
	expect(r.github.created).toHaveLength(1);
	const pr = r.github.created[0];
	expect(pr?.title).toBe('chore: acme canon 3.0.0');
	expect(pr?.body.startsWith('Canon 3.0.0 applied.\n')).toBe(true);
	const served = r.journal.filter((l) => l.startsWith('served '));
	expect(served).toStrictEqual(['served @acme/utils@3.0.0', 'served acme-engine@3.0.0']);
	expect(served).toHaveLength(2);
	expect(ownerNames([r.out, r.err, pr?.title, pr?.body].join('\n'), [dir])).toStrictEqual([]);
	expect(r.out).toContain(PR_URL);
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

test('каталог канона acme удаляется при выходе процесса, который его создал', async () => {
	// Процесс — `bun test`: он не посылает 'exit', и каталог, убираемый одним обработчиком выхода, оставался бы.
	const tmp = mkdtempSync(join(tmpdir(), 'stack-acme-exit-'));
	const file = join(tmp, 'print-root.test.ts');
	writeFileSync(
		file,
		`import { test } from 'bun:test';
import { ACME_ROOT } from ${JSON.stringify(join(import.meta.dir, 'testkit-acme.ts'))};
test('печатает каталог', () => {
	console.log('ACME_ROOT=' + ACME_ROOT);
});
`,
	);
	const rootOf = (r: { stdout: Buffer | string }) =>
		/^ACME_ROOT=(.+)$/m.exec(r.stdout.toString())?.[1] ?? '';
	const plain = Bun.spawnSync(['bun', 'test', file], { cwd: tmp, env: testEnv() });
	// Раннер, который после выхода процесса убивает всю его группу (verify-task) или получает Ctrl-C: сторож
	// в своей группе (detached) уцелеет и уберёт каталог.
	const child = spawn('sh', ['-c', 'bun test "$0"; kill -KILL 0', file], {
		cwd: tmp,
		env: testEnv(),
		detached: true,
		stdio: ['ignore', 'pipe', 'inherit'],
	});
	let stdout = '';
	child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
	const signal = await new Promise<NodeJS.Signals | null>((resolve) =>
		child.on('close', (_code, sig) => resolve(sig)),
	);
	const killed = { stdout };
	rmSync(tmp, { recursive: true, force: true });
	expect(plain.exitCode).toBe(0);
	expect(signal).toBe('SIGKILL');
	for (const r of [plain, killed]) {
		expect(rootOf(r)).toContain('acme-canon-');
		expect(existsSync(rootOf(r))).toBe(false);
	}
});
