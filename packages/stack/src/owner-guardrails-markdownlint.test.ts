import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { markdownlintTool } from '@alxwlw/stack-engine/internal/guardrails-markdownlint.ts';
import { gitRepo, isolateGitConfig } from '@alxwlw/stack-engine/internal/testkit.ts';
import { parts, walkReal } from '@alxwlw/stack-engine/internal/testkit-walk.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { canonFile } from './testkit-owner.ts';

const DEPENDENCY = (
	JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'engine', 'package.json'), 'utf8')) as {
		dependencies: Record<string, string>;
	}
).dependencies['markdownlint-cli2'];

describe('настоящий раннер', () => {
	const TIMEOUT = 30_000;
	const dirs: string[] = [];
	let restoreGit = (): void => {};
	beforeAll(() => {
		restoreGit = isolateGitConfig();
	});
	afterAll(() => {
		restoreGit();
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	const BAD = '# T\n\n```\nx\n```\n';

	// Обход [markdownlint-cli2] на закоммиченных файлах: копию и argv собирает обход; корень после него пуст.
	function lintRuns(
		files: Record<string, string>,
		env?: Record<string, string>,
		untracked: Record<string, string> = {},
	) {
		const { dir, remote } = gitRepo(files);
		dirs.push(dir, remote);
		for (const [path, text] of Object.entries(untracked)) writeFileSync(join(dir, path), text);
		const { out, leftovers, runs } = walkReal(
			[markdownlintTool],
			dir,
			env === undefined ? {} : { env },
		);
		expect(leftovers).toStrictEqual([]);
		const tools = parts(out).tools;
		expect(tools.map((t) => t.name)).toStrictEqual(['markdownlint-cli2']);
		return { part: tools[0]?.part, runs, dir };
	}
	const lint = (files: Record<string, string>, env?: Record<string, string>) =>
		lintRuns(files, env).part;
	// Часть прочитана раннером: версия отчёта — dependencies пакета, files — число кандидатов (*.md, *.mdx).
	function hits(part: ReturnType<typeof lint>, files: number): string[] {
		if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
		expect(DEPENDENCY).toMatch(/^\d+\.\d+\.\d+$/);
		expect([part.version, part.files]).toStrictEqual([DEPENDENCY ?? '', files]);
		return part.violations.map((v) => `${v.rule} ${v.path}:${v.line}`);
	}

	const CANON_FILES = {
		'.markdownlint-cli2.jsonc': canonFile('.markdownlint-cli2.jsonc'),
		'doc.md': BAD,
	};
	const FINDING = ['MD040 doc.md:3'];

	test.each([
		['preload отсутствующего файла', 'preload = ["./missing.ts"]\n', {}],
		[
			'preload файла, который бросает',
			'preload = ["./boom.ts"]\n',
			{ 'boom.ts': "throw new Error('boom');\n" },
		],
	])(
		'bunfig копии с preload не ломает раннер: %s',
		(_name, bunfig, extra) => {
			const part = lint({ ...CANON_FILES, 'bunfig.toml': bunfig, ...extra });
			expect(hits(part, 1)).toStrictEqual(FINDING);
		},
		TIMEOUT,
	);

	test(
		'bunfig пользователя не мешает (охрана: bun его и так не читает)',
		() => {
			const home = mkdtempSync(join(tmpdir(), 'stack-mdhome-'));
			dirs.push(home);
			writeFileSync(join(home, '.bunfig.toml'), 'preload = ["./missing.ts"]\n');
			// HOME и XDG_CONFIG_HOME — окружение прогона группы, как у сквозных тестов CLI.
			const part = lint(CANON_FILES, { HOME: home, XDG_CONFIG_HOME: home });
			expect(hits(part, 1)).toStrictEqual(FINDING);
		},
		TIMEOUT,
	);

	test(
		'канонный конфиг: игнор-файл и канонные ignores действуют, файлы с пробелом и # — находки',
		() => {
			const part = lint({
				'.markdownlint-cli2.jsonc': canonFile('.markdownlint-cli2.jsonc'),
				'.markdownlintignore': 'ignored-by-mli/\n',
				'README.md': BAD,
				'with space.md': BAD,
				'#hash.md': BAD,
				'docs/plans/p.md': BAD,
				'ignored-by-mli/x.md': BAD,
				'clean.md': '# T\n',
			});
			expect(hits(part, 6).sort()).toStrictEqual([
				'MD040 #hash.md:3',
				'MD040 README.md:3',
				'MD040 with space.md:3',
			]);
		},
		TIMEOUT,
	);

	test(
		'неотслеживаемый файл корня не читается: раннер идёт в копии отслеживаемых файлов',
		() => {
			const { part } = lintRuns(CANON_FILES, undefined, { 'local.md': BAD });
			expect(hits(part, 1)).toStrictEqual(FINDING);
		},
		TIMEOUT,
	);

	test(
		'правило со степенью warning — находка при коде 0',
		() => {
			const { part, runs } = lintRuns({
				'.markdownlint-cli2.jsonc':
					'{ "globs": ["**/*.md"], "config": { "default": false, "MD040": "warning" } }',
				'a.md': BAD,
			});
			expect(hits(part, 1)).toStrictEqual(['MD040 a.md:3']);
			// Отчёт раннера (stdout запуска): код main 0, результаты напечатаны, степень — warning.
			expect(JSON.parse(runs.at(-1)?.out ?? '')).toMatchObject({
				code: 0,
				formatted: true,
				results: [{ severity: 'warning' }],
			});
		},
		TIMEOUT,
	);

	test(
		'"fix": true в конфиге репозитория файл не переписывает (правило с автоисправлением)',
		() => {
			const FIXABLE = '#T\n';
			const { part, dir } = lintRuns({
				'.markdownlint-cli2.jsonc':
					'{ "globs": ["**/*.md"], "fix": true, "config": { "default": false, "MD018": true } }',
				'a.md': FIXABLE,
				'b.md': FIXABLE,
			});
			// Находки остались: исправленное раннер не показал бы. Запуск идёт в копии: проверки корня ниже
			// охраняют только сам корень.
			expect(hits(part, 2)).toStrictEqual(['MD018 a.md:1', 'MD018 b.md:1']);
			expect(readFileSync(join(dir, 'a.md'), 'utf8')).toBe(FIXABLE);
			expect(readFileSync(join(dir, 'b.md'), 'utf8')).toBe(FIXABLE);
		},
		TIMEOUT,
	);

	test(
		'битый конфиг — недоступность Unable to use configuration file',
		() => {
			expect(lint({ '.markdownlint-cli2.jsonc': '{ "globs": [', 'a.md': BAD })).toStrictEqual({
				unavailable: expect.stringMatching(/^Unable to use configuration file/),
			});
		},
		TIMEOUT,
	);

	test(
		'конфига нет — no globs, а не «чисто»',
		() => {
			expect(lint({ 'a.md': BAD })).toStrictEqual({
				unavailable: 'no globs: the markdownlint-cli2 config is missing or lists none',
			});
		},
		TIMEOUT,
	);

	test(
		'customRules с пакетом, которого нет, — недоступность, а не «чисто»',
		() => {
			const part = lint({
				'.markdownlint-cli2.jsonc':
					'{ "globs": ["**/*.md"], "customRules": ["markdownlint-rule-nope"] }',
				'a.md': BAD,
			});
			expect(part).toStrictEqual({
				unavailable: expect.stringContaining("Unable to import module 'markdownlint-rule-nope'"),
			});
		},
		TIMEOUT,
	);

	test(
		'версия отчёта равна dependencies markdownlint-cli2 пакета stack',
		() => {
			const part = lint({
				'.markdownlint-cli2.jsonc': '{ "globs": ["**/*.md"] }',
				'a.md': '# T\n',
			});
			expect(hits(part, 1)).toStrictEqual([]);
		},
		TIMEOUT,
	);
});
