import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import {
	markdownlintCommand,
	parseMarkdownlint,
} from '../../engine/src/guardrails-markdownlint.ts';
import { spawnRunner } from '../../engine/src/guardrails-port.ts';
import { repoDir, testEnv } from '../../engine/src/testkit.ts';
import { launchEnvironment } from '../../engine/src/testkit-guardrails-legacy.ts';
import { canonFile } from './testkit-owner.ts';

const DEPENDENCY = (
	JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'engine', 'package.json'), 'utf8')) as {
		dependencies: Record<string, string>;
	}
).dependencies['markdownlint-cli2'];

describe('настоящий раннер', () => {
	const TIMEOUT = 30_000;
	const dirs: string[] = [];
	afterAll(() => {
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	const BAD = '# T\n\n```\nx\n```\n';
	const fixture = (files: Record<string, string>): string => {
		const dir = repoDir(files);
		dirs.push(dir);
		return dir;
	};
	const runIn = (dir: string) => {
		const { cmd, argv } = markdownlintCommand();
		return spawnRunner(dir)(cmd, argv, dir, launchEnvironment(testEnv()));
	};
	const parsed = (dir: string) => {
		const p = parseMarkdownlint(runIn(dir));
		if ('unavailable' in p) throw new Error(p.unavailable);
		return p;
	};

	const CANON_FILES = {
		'.markdownlint-cli2.jsonc': canonFile('.markdownlint-cli2.jsonc'),
		'doc.md': BAD,
	};
	const FINDING = [{ rule: 'MD040', path: 'doc.md', line: 3 }];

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
			const dir = fixture({ ...CANON_FILES, 'bunfig.toml': bunfig, ...extra });
			const { violations } = parsed(dir);
			expect(violations).toMatchObject(FINDING);
			expect(violations).toHaveLength(1);
		},
		TIMEOUT,
	);

	test(
		'bunfig пользователя не мешает (охрана: bun его и так не читает)',
		() => {
			const home = mkdtempSync(join(tmpdir(), 'stack-mdhome-'));
			dirs.push(home);
			writeFileSync(join(home, '.bunfig.toml'), 'preload = ["./missing.ts"]\n');
			const dir = fixture(CANON_FILES);
			const { cmd, argv } = markdownlintCommand();
			const r = spawnRunner(dir)(cmd, argv, dir, {
				...launchEnvironment(testEnv()),
				HOME: home,
				XDG_CONFIG_HOME: home,
			});
			const p = parseMarkdownlint(r);
			if ('unavailable' in p) throw new Error(p.unavailable);
			expect(p.violations).toMatchObject(FINDING);
			expect(p.violations).toHaveLength(1);
		},
		TIMEOUT,
	);

	test(
		'канонный конфиг: игнор-файл и канонные ignores действуют, файлы с пробелом и # — находки',
		() => {
			const dir = fixture({
				'.markdownlint-cli2.jsonc': canonFile('.markdownlint-cli2.jsonc'),
				'.markdownlintignore': 'ignored-by-mli/\n',
				'README.md': BAD,
				'with space.md': BAD,
				'#hash.md': BAD,
				'docs/plans/p.md': BAD,
				'ignored-by-mli/x.md': BAD,
				'clean.md': '# T\n',
			});
			const { violations } = parsed(dir);
			expect(violations.map((v) => `${v.path}:${v.line} ${v.rule}`).sort()).toStrictEqual([
				'#hash.md:3 MD040',
				'README.md:3 MD040',
				'with space.md:3 MD040',
			]);
		},
		TIMEOUT,
	);

	test(
		'правило со степенью warning — находка при коде 0',
		() => {
			const dir = fixture({
				'.markdownlint-cli2.jsonc':
					'{ "globs": ["**/*.md"], "config": { "default": false, "MD040": "warning" } }',
				'a.md': BAD,
			});
			const r = runIn(dir);
			expect(JSON.parse(r.out)).toMatchObject({ code: 0, formatted: true });
			const { violations } = parsed(dir);
			expect(violations).toMatchObject([{ rule: 'MD040', path: 'a.md', line: 3 }]);
			expect(violations).toHaveLength(1);
		},
		TIMEOUT,
	);

	test(
		'"fix": true в конфиге репозитория файл не переписывает (правило с автоисправлением)',
		() => {
			const FIXABLE = '#T\n';
			const dir = fixture({
				'.markdownlint-cli2.jsonc':
					'{ "globs": ["**/*.md"], "fix": true, "config": { "default": false, "MD018": true } }',
				'a.md': FIXABLE,
				'b.md': FIXABLE,
			});
			const { violations } = parsed(dir);
			expect(violations).toMatchObject([
				{ rule: 'MD018', path: 'a.md', line: 1 },
				{ rule: 'MD018', path: 'b.md', line: 1 },
			]);
			expect(readFileSync(join(dir, 'a.md'), 'utf8')).toBe(FIXABLE);
			expect(readFileSync(join(dir, 'b.md'), 'utf8')).toBe(FIXABLE);
		},
		TIMEOUT,
	);

	test(
		'битый конфиг — недоступность Unable to use configuration file',
		() => {
			const dir = fixture({ '.markdownlint-cli2.jsonc': '{ "globs": [', 'a.md': BAD });
			expect(parseMarkdownlint(runIn(dir))).toMatchObject({
				unavailable: expect.stringMatching(/^Unable to use configuration file/),
			});
		},
		TIMEOUT,
	);

	test(
		'конфига нет — no globs, а не «чисто»',
		() => {
			const dir = fixture({ 'a.md': BAD });
			expect(parseMarkdownlint(runIn(dir))).toStrictEqual({
				unavailable: 'no globs: the markdownlint-cli2 config is missing or lists none',
			});
		},
		TIMEOUT,
	);

	test(
		'customRules с пакетом, которого нет, — недоступность, а не «чисто»',
		() => {
			const dir = fixture({
				'.markdownlint-cli2.jsonc':
					'{ "globs": ["**/*.md"], "customRules": ["markdownlint-rule-nope"] }',
				'a.md': BAD,
			});
			expect(parseMarkdownlint(runIn(dir))).toMatchObject({
				unavailable: expect.stringContaining("Unable to import module 'markdownlint-rule-nope'"),
			});
		},
		TIMEOUT,
	);

	test(
		'версия отчёта равна dependencies markdownlint-cli2 пакета stack',
		() => {
			const dir = fixture({
				'.markdownlint-cli2.jsonc': '{ "globs": ["**/*.md"] }',
				'a.md': '# T\n',
			});
			expect(DEPENDENCY).toMatch(/^\d+\.\d+\.\d+$/);
			expect(parsed(dir).version).toBe(DEPENDENCY ?? '');
		},
		TIMEOUT,
	);
});
