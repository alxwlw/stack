import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { BARE, repoDir, UNMET_PEER_LOCK } from '@alxwlw/stack-engine/internal/testkit.ts';
import { describe, expect, test } from 'bun:test';
import { parse as parseJsonc } from 'jsonc-parser';

import { initRepo, runOwnerStack, syncDir } from './testkit-owner-acceptance.ts';

// Команды на каталоге канона владельца: то, чего у «acme» нет — init и sync на его файлах, правило
// dependabot-config и подсказки по его числам, устаревшая группа renovate, группы peers и libs.
// Прочие случаи — command-repo.test.ts.
test('check до sync — код 1, после sync — код 0', async () => {
	const dir = repoDir(BARE);
	initRepo(dir);
	expect((await runOwnerStack(['check'], dir)).code).toBe(1);
	const synced = await runOwnerStack(['sync'], dir);
	expect(synced.code).toBe(0);
	expect(synced.out).toContain('seeded');
	expect(synced.out).toContain('updated');
	expect((await runOwnerStack(['check'], dir)).code).toBe(0);
});

test('повторный sync — без изменений, код 0', async () => {
	const dir = repoDir(BARE);
	initRepo(dir);
	syncDir(dir);
	const again = await runOwnerStack(['sync'], dir);
	expect(again.code).toBe(0);
	expect(again.out).toContain('already up to date');
});

test('подавленная находка печатается предупреждением, код 0', async () => {
	const dir = repoDir(BARE);
	initRepo(dir);
	syncDir(dir);
	rmSync(join(dir, '.editorconfig'));
	// jsonc-parser, не JSON.parse: .stack.jsonc — JSONC (trailing comma), как читает readStackConfig.
	const cfg = parseJsonc(readFileSync(join(dir, '.stack.jsonc'), 'utf8')) as Record<
		string,
		unknown
	>;
	cfg.exceptions = [{ file: '.editorconfig', reason: 'тест: намеренно подавлено' }];
	writeFileSync(join(dir, '.stack.jsonc'), JSON.stringify(cfg, null, '\t'));
	const r = await runOwnerStack(['check'], dir);
	expect(r.code).toBe(0);
	expect(r.err).toContain('тест: намеренно подавлено');
	expect(r.err).toContain('.editorconfig');
	expect(r.out).toContain('no drift');
});

// конфиг dependabot в репо — находка dependabot-config: её правят руками (перенос в Renovate), sync файл не трогает.
const DEPENDABOT_CONFIG =
	"version: 2\nupdates:\n  - package-ecosystem: 'npm'\n    directory: '/'\n    schedule:\n      interval: 'weekly'\n";

function syncedRepo(): string {
	const dir = repoDir(BARE);
	initRepo(dir);
	syncDir(dir);
	mkdirSync(join(dir, '.github'), { recursive: true });
	writeFileSync(join(dir, '.github/dependabot.yml'), DEPENDABOT_CONFIG);
	return dir;
}

test('check: находка, которую sync не чинит, — без совета stack sync', async () => {
	const r = await runOwnerStack(['check'], syncedRepo());
	expect(r.code).toBe(1);
	expect(r.err).toContain('dependabot-config');
	expect(r.err).not.toContain('Fix with: stack sync');
	expect(r.err).toContain('1 finding(s). stack sync does not fix these — fix them by hand');
});

test('check: смесь — в подсказке оба числа', async () => {
	const dir = syncedRepo();
	rmSync(join(dir, '.editorconfig'));
	rmSync(join(dir, '.oxfmtrc.jsonc'));
	const r = await runOwnerStack(['check'], dir);
	expect(r.code).toBe(1);
	expect(r.err).toContain('3 finding(s): 2 fixable with: stack sync, 1 to fix by hand');
});

test('check: подавленная находка не входит в числа подсказки', async () => {
	const dir = syncedRepo();
	rmSync(join(dir, '.editorconfig'));
	const cfg = parseJsonc(readFileSync(join(dir, '.stack.jsonc'), 'utf8')) as Record<
		string,
		unknown
	>;
	cfg.exceptions = [{ file: '.editorconfig', reason: 'тест: подавлено' }];
	writeFileSync(join(dir, '.stack.jsonc'), JSON.stringify(cfg, null, '\t'));
	const r = await runOwnerStack(['check'], dir);
	expect(r.code).toBe(1);
	expect(r.err).toContain('1 finding(s). stack sync does not fix these');
});

test('check: всё чинит sync — подсказка прежняя', async () => {
	const dir = repoDir(BARE);
	initRepo(dir);
	syncDir(dir);
	rmSync(join(dir, '.editorconfig'));
	const r = await runOwnerStack(['check'], dir);
	expect(r.code).toBe(1);
	expect(r.err).toMatch(/\n\d+ finding\(s\)\. Fix with: stack sync\n/);
});

// Группа renovate устарела и ничего не включает: репо с ней и без конфига Renovate получает засев
// от sync, и check после этого чист — прежнее правило про ignore краснело на засеянном пресете.
test('with renovate без конфига Renovate: sync засевает renovate.json5, check — код 0 без находок', async () => {
	const dir = repoDir(BARE);
	expect((await runOwnerStack(['init', '--profile', 'node', '--with', 'renovate'], dir)).code).toBe(
		0,
	);
	expect(existsSync(join(dir, 'renovate.json5'))).toBe(false);
	const synced = await runOwnerStack(['sync'], dir);
	expect(synced.code).toBe(0);
	expect(readFileSync(join(dir, 'renovate.json5'), 'utf8')).toContain(
		'github>alxwlw/stack//renovate/canon.json5#v1',
	);
	const checked = await runOwnerStack(['check'], dir);
	expect(checked.err).not.toContain('renovate');
	expect(checked.code).toBe(0);
});

test('init с опечаткой во второй --with — код 2, файл не создан', async () => {
	const dir = repoDir(BARE);
	const r = await runOwnerStack(
		['init', '--profile', 'node', '--with', 'libs', '--with', 'moon-task'],
		dir,
	);
	expect(r.code).toBe(2);
	expect(r.err).toContain('unknown group "moon-task"');
	expect(existsSync(join(dir, '.stack.jsonc'))).toBe(false);
});

describe('peers-baseline на подставных портах', () => {
	test('peers-baseline: --init и --allow-grow вместе — код 2, файл не создан', async () => {
		const dir = repoDir(BARE);
		initRepo(dir, { with: ['peers'] });
		syncDir(dir);
		writeFileSync(join(dir, 'pnpm-lock.yaml'), UNMET_PEER_LOCK);
		const r = await runOwnerStack(['peers-baseline', '--init', '--allow-grow'], dir);
		expect(r.code).toBe(2);
		expect(r.err).toBe('--init and --allow-grow do not go together\n');
		expect(existsSync(join(dir, '.stack-peers-baseline.json'))).toBe(false);
	});

	test('peers-baseline без группы peers — код 2, сообщение называет with', async () => {
		const dir = repoDir(BARE);
		initRepo(dir);
		writeFileSync(join(dir, 'pnpm-lock.yaml'), UNMET_PEER_LOCK);
		const r = await runOwnerStack(['peers-baseline', '--init'], dir);
		expect(r.code).toBe(2);
		expect(r.err).toBe('peers-baseline needs "peers" in "with" of .stack.jsonc\n');
	});
});
