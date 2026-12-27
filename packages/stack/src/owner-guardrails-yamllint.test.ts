import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { spawnRunner } from '@alxwlw/stack-engine/internal/guardrails-port.ts';
import { launchEnvironment } from '@alxwlw/stack-engine/internal/guardrails-walk.ts';
import {
	YAMLLINT_VERSION,
	yamllintArgv,
	yamllintTool,
} from '@alxwlw/stack-engine/internal/guardrails-yamllint.ts';
import {
	gitRepo,
	isolateGitConfig,
	protoBin,
	repoDir,
	testEnv,
} from '@alxwlw/stack-engine/internal/testkit.ts';
import { parts, walkReal } from '@alxwlw/stack-engine/internal/testkit-walk.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { canonFile } from './testkit-owner.ts';

describe('настоящий uv и yamllint', () => {
	const TIMEOUT = 60_000;
	const dirs: string[] = [];
	let restoreGit = (): void => {};
	beforeAll(() => {
		restoreGit = isolateGitConfig();
	});
	afterAll(() => {
		restoreGit();
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	const FILES: Record<string, string> = {
		'.yamllint': canonFile('.yamllint'),
		'.yamllint-canon-ignores': canonFile('.yamllint-canon-ignores'),
		'.yamllint-ignores': `${canonFile('.yamllint-ignores')}ignored/\n`,
		'dup.yml': 'a: 1\na: 2\n',
		'truthy.yaml': 'a: yes\n',
		'ignored/x.yml': 'a: 1\na: 2\n',
		'notyaml.txt': 'a: 1\na: 2\n',
	};
	// Три YAML-файла в наборе: два с находками и один под игнором (игнор действует внутри yamllint).
	const YAML_FILES = 3;

	// Обход [yamllint] на закоммиченных файлах: cwd и argv собирает обход; корень после него пуст.
	const lint = (files: Record<string, string>, env?: Record<string, string>) => {
		const { dir, remote } = gitRepo(files);
		dirs.push(dir, remote);
		const { out, leftovers } = walkReal([yamllintTool], dir, env === undefined ? {} : { env });
		expect(leftovers).toStrictEqual([]);
		const tools = parts(out).tools;
		expect(tools.map((t) => t.name)).toStrictEqual(['yamllint']);
		return tools[0]?.part;
	};
	// Часть прочитана: версия — YAMLLINT_VERSION (uv пина корня нашёлся, иначе была бы недоступность).
	const hits = (part: ReturnType<typeof lint>): string[] => {
		if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
		expect([part.version, part.files]).toStrictEqual([YAMLLINT_VERSION, YAML_FILES]);
		return part.violations.map((v) => `${v.rule} ${v.path}:${v.line}`).sort();
	};

	test(
		'две находки: key-duplicates и truthy; игнор и не-YAML не попадают',
		() => {
			expect(hits(lint(FILES))).toStrictEqual(['key-duplicates dup.yml:2', 'truthy truthy.yaml:1']);
		},
		TIMEOUT,
	);

	test(
		'нет .yamllint-ignores — недоступность FileNotFoundError, а не «чисто»',
		() => {
			const { '.yamllint-ignores': _, ...without } = FILES;
			expect(lint(without)).toStrictEqual({
				unavailable: expect.stringMatching(/^FileNotFoundError/),
			});
		},
		TIMEOUT,
	);

	test(
		'холодный кэш без сети — недоступность error: No solution found',
		() => {
			const cache = mkdtempSync(join(tmpdir(), 'stack-uv-cache-'));
			dirs.push(cache);
			const part = lint(FILES, { UV_OFFLINE: '1', UV_CACHE_DIR: cache });
			expect(part).toStrictEqual({
				unavailable: expect.stringMatching(/^error: No solution found/),
			});
		},
		TIMEOUT,
	);

	test(
		'yamllint --version печатает версию из константы',
		() => {
			// Названное исключение: версию yamllint обход не читает, запуск — вручную.
			const dir = repoDir(FILES);
			dirs.push(dir);
			// argv — из yamllintArgv с хвостом `-f parsable -c <config> .`, заменённым на `--version`.
			const r = spawnRunner(dir)(
				protoBin('uv'),
				[...yamllintArgv('.yamllint').slice(0, -5), '--version'],
				dir,
				launchEnvironment([yamllintTool], testEnv()),
			);
			expect(r.out.trim()).toBe(`yamllint ${YAMLLINT_VERSION}`);
		},
		TIMEOUT,
	);
});
