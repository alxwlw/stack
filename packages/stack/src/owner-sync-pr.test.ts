import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { type NewPr, prBody, SYNC_PR_WAIT } from '../../engine/src/sync-pr.ts';
import {
	fakeGitHub,
	git,
	gitRepo,
	isolateGitConfig,
	NODE_PKG,
	opts,
	PR_URL,
	put,
} from '../../engine/src/testkit.ts';
import { OWNER_SOURCE } from './testkit-owner.ts';
import { publishOwner, runOwnerSyncPr } from './testkit-owner-acceptance.ts';

// Тексты sync-PR канона владельца и его sync.yml — буквально: их видит потребитель.
let restore: () => void;
beforeAll(() => {
	restore = isolateGitConfig();
});
afterAll(() => restore());

describe('publishChanges', () => {
	test('commit: автор и коммитер — бот, сообщение, ветка от HEAD; вывод', async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		const tip = git(dir, 'rev-parse', 'main');
		put(dir, 'b.txt', 'b');
		const { github } = fakeGitHub();
		const r = await publishOwner(opts(dir), github);
		const bot = 'acme-bot[bot] <42+acme-bot[bot]@users.noreply.github.com>';
		expect(git(remote, 'log', '-1', '--format=%an <%ae>|%cn <%ce>|%s', 'stack/v1.2.3')).toBe(
			`${bot}|${bot}|chore(stack): канон 1.2.3\n`,
		);
		expect(git(remote, 'rev-parse', 'stack/v1.2.3^')).toBe(tip);
		expect(r.out).toEqual(['pushed stack/v1.2.3', `opened PR ${PR_URL}`]);
	});

	test('PR: заголовок, head, без --base — база из defaultBranch', async () => {
		const { dir } = gitRepo({ 'a.txt': 'a' });
		put(dir, 'b.txt', 'b');
		const { github, created } = fakeGitHub();
		await publishOwner(opts(dir), github);
		expect(created).toHaveLength(1);
		const pr = created[0] as NewPr;
		expect(pr.head).toBe('stack/v1.2.3');
		expect(pr.title).toBe('chore(stack): канон 1.2.3');
		expect(pr.base).toBe('main');
	});

	test("хуки consumer'а не запускаются — ни из .git/hooks, ни из core.hooksPath", async () => {
		const { dir, remote } = gitRepo({ 'a.txt': 'a' });
		const log = join(mkdtempSync(join(tmpdir(), 'stack-hooklog-')), 'hooks.log');
		const external = mkdtempSync(join(tmpdir(), 'stack-hooks-'));
		const hooks = [
			'pre-commit',
			'prepare-commit-msg',
			'commit-msg',
			'post-commit',
			'post-checkout',
			'reference-transaction',
			'pre-push',
		];
		for (const base of [join(dir, '.git', 'hooks'), external]) {
			mkdirSync(base, { recursive: true });
			for (const hook of hooks) {
				const path = join(base, hook);
				writeFileSync(path, `#!/bin/sh\necho ${hook} >> ${log}\nexit 1\n`);
				chmodSync(path, 0o755);
			}
		}
		git(dir, 'config', 'core.hooksPath', external);
		put(dir, 'b.txt', 'b');
		const { github } = fakeGitHub();
		const r = await publishOwner(opts(dir), github);
		expect(r.code).toBe(0);
		expect(existsSync(log)).toBe(false);
		expect(git(remote, 'log', '-1', '--format=%s', 'stack/v1.2.3')).toBe(
			'chore(stack): канон 1.2.3\n',
		);
	});

	test('prBody — текст описания PR, список пофайлово', () => {
		expect(prBody(OWNER_SOURCE.settings.syncPr, '1.2.3', ['a.txt', 'b/c.txt'])).toBe(
			'Канон `@alxwlw/stack@1.2.3` применён к репозиторию.\n\nИзменённые файлы:\n- a.txt\n- b/c.txt\n\nРелиз: https://github.com/alxwlw/stack/releases/tag/v1.2.3\n',
		);
	});
});

describe('syncPr', () => {
	test('SYNC_PR_WAIT — те же ATTEMPTS и INTERVAL, что у шага ожидания sync.yml', () => {
		const wf = parseYaml(
			readFileSync(
				join(import.meta.dir, '..', '..', '..', '.github', 'workflows', 'sync.yml'),
				'utf8',
			),
		) as { jobs?: Record<string, { steps?: { name?: string; env?: Record<string, string> }[] }> };
		const step = Object.values(wf.jobs ?? {})
			.flatMap((j) => j.steps ?? [])
			.find((x) => x.name === 'дождаться версии в npm');
		expect(SYNC_PR_WAIT).toEqual({
			attempts: Number(step?.env?.ATTEMPTS),
			intervalMs: Number(step?.env?.INTERVAL) * 1000,
		});
	});

	test('реестр не показал транзитивный свой пакет — код 1, пакет назван, процессов нет', async () => {
		const { dir } = gitRepo({ '.stack.jsonc': '{ "profile": "node" }', 'package.json': NODE_PKG });
		const r = await runOwnerSyncPr(
			dir,
			{},
			{ served: (name) => (name === '@alxwlw/repo-rules' ? 'unlisted' : 'served') },
		);
		expect(r.code).toBe(1);
		expect(r.err.at(-1)).toContain(`@alxwlw/repo-rules@${OWNER_SOURCE.manifest.version}`);
		expect(r.journal.every((l) => l.startsWith('served '))).toBe(true);
		expect(r.journal).toContain(`served @alxwlw/repo-rules@${OWNER_SOURCE.manifest.version}`);
	});

	test('удержанные sync строки — в stderr, не в stdout', async () => {
		const { dir } = gitRepo({
			'.stack.jsonc':
				'{ "profile": "node", "with": [], "exceptions": [{ "file": ".editorconfig", "reason": "свой отступ" }] }',
			'.editorconfig': 'свой\n',
		});
		const r = await runOwnerSyncPr(dir);
		expect(r.err.join('\n')).toContain('allowed (свой отступ): .editorconfig');
		expect(r.out.join('\n')).not.toContain('allowed (');
	});
});
