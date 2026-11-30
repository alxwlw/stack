import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import {
	markdownlintCommand,
	type MarkdownlintReport,
	type MarkdownlintResult,
	markdownlintTool,
} from './guardrails-markdownlint.ts';
import { guardrailsNotes } from './guardrails-rule.ts';
import type { GuardrailRun } from './guardrails-tool.ts';
import { cleanMade, fakeTool, keyOf, OK, parts, rowKey, walk } from './testkit-walk.ts';

afterAll(cleanMade);

const GIT = 'git ls-files -z';
const NO_FILES = { skipped: 'no files' } as const;
const COMMAND = markdownlintCommand();
const RUN = rowKey(COMMAND.cmd, COMMAND.argv);
const tracked = (...paths: string[]): GuardrailRun => OK(paths.map((p) => `${p}\0`).join(''));
const reportOf = (
	results: MarkdownlintResult[],
	over: Partial<MarkdownlintReport> = {},
): GuardrailRun =>
	OK(JSON.stringify({ version: '9.8.7', code: 0, formatted: true, results, ...over }));
const warning: MarkdownlintResult = {
	fileName: 'docs/a.md',
	lineNumber: 4,
	ruleNames: ['MD040', 'fenced-code-language'],
	ruleDescription: 'Fenced code blocks should have a language specified',
	errorDetail: null,
	severity: 'warning',
};
const FOUND = {
	version: '9.8.7',
	files: 3,
	violations: [
		{
			tool: 'markdownlint-cli2',
			rule: 'MD040',
			path: 'docs/a.md',
			line: 4,
			message: 'Fenced code blocks should have a language specified',
		},
	],
};
const toolsOf = (out: Parameters<typeof parts>[0]) => parts(out).tools;

describe('markdownlint-cli2: запуск через обход', () => {
	const TRACKED = ['README.md', 'docs/a.md', 'docs/b.mdx', 'c.txt'];
	const files = {
		...Object.fromEntries(TRACKED.map((p) => [p, '# x\n'])),
		'local.md': 'x\n',
	};

	test('журнал — только свои вызовы: список файлов и раннер в копии', () => {
		let cwd: string | undefined;
		walk(
			{
				files,
				tools: [markdownlintTool],
				rows: {
					[GIT]: tracked(...TRACKED),
					[RUN]: (c) => {
						cwd = c;
						return reportOf([warning]);
					},
				},
			},
			({ calls, tmp, dir }) => {
				expect(calls.map(keyOf)).toStrictEqual([GIT, RUN]);
				expect(cwd?.startsWith(join(tmp, 'stack-gitleaks-'))).toBe(true);
				expect(cwd).not.toBe(dir);
			},
		);
	});

	test('Markdown есть — версия из отчёта, files — кандидаты, в копии только отслеживаемые, копия убрана', () => {
		let list: string[] = [];
		walk(
			{
				files,
				tools: [markdownlintTool],
				rows: {
					[GIT]: tracked(...TRACKED),
					[RUN]: (cwd) => {
						list = readdirSync(cwd ?? '/nonexistent').sort();
						return reportOf([warning]);
					},
				},
			},
			({ out, tmp }) => {
				expect(toolsOf(out)).toStrictEqual([{ name: 'markdownlint-cli2', part: FOUND }]);
				expect(list).toStrictEqual(['README.md', 'c.txt', 'docs']);
				expect(readdirSync(tmp)).toStrictEqual([]);
				expect(guardrailsNotes(out)).toStrictEqual([
					'guardrails markdownlint-cli2 9.8.7: 3 file(s), 1 finding(s)',
				]);
			},
		);
	});

	test('Markdown нет — раннер не вызван, часть skipped', () => {
		walk(
			{
				files: { 'a.txt': 'x\n', 'b.markdown': '# x\n', 'C.MD': '# x\n' },
				tools: [markdownlintTool],
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([{ name: 'markdownlint-cli2', part: NO_FILES }]);
				expect(calls.map(keyOf)).toStrictEqual([GIT]);
			},
		);
	});

	test('раннер недоступен (код 2, stderr) — часть недоступна с этой строкой', () => {
		walk(
			{
				files: { 'README.md': '# x\n' },
				tools: [markdownlintTool],
				rows: {
					[RUN]: {
						code: 2,
						out: '',
						err: "Unable to use configuration file '/c/.markdownlint-cli2.jsonc'\n",
					},
				},
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{
						name: 'markdownlint-cli2',
						part: { unavailable: "Unable to use configuration file '/c/.markdownlint-cli2.jsonc'" },
					},
				]);
			},
		);
	});

	test('раннер недоступен — соседняя запись прочитана своей частью', () => {
		walk(
			{
				files: { 'README.md': '# x\n', 'b.beta': 'x\n' },
				tools: [markdownlintTool, fakeTool('beta')],
				rows: {
					[RUN]: { code: 2, out: '', err: 'Unable to use configuration file\n' },
					'/bin/beta b.beta': OK('[]'),
				},
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'markdownlint-cli2', part: { unavailable: 'Unable to use configuration file' } },
					{ name: 'beta', part: { version: '1.2.3', files: 1, violations: [] } },
				]);
			},
		);
	});

	test('нет конфига — код отчёта 2, недоступность no globs', () => {
		walk(
			{
				files: { 'README.md': '# x\n' },
				tools: [markdownlintTool],
				rows: { [RUN]: reportOf([], { code: 2 }) },
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{
						name: 'markdownlint-cli2',
						part: {
							unavailable: 'no globs: the markdownlint-cli2 config is missing or lists none',
						},
					},
				]);
			},
		);
	});

	test('причина markdownlint: путь копии — путь репозитория, голый каталог — точка', () => {
		walk(
			{
				files: { 'README.md': '# x\n' },
				tools: [markdownlintTool],
				rows: { [RUN]: (c) => ({ code: 1, out: '', err: `boom ${c}/x in ${c}\n` }) },
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'markdownlint-cli2', part: { unavailable: 'boom x in .' } },
				]);
			},
		);
	});

	test('сбой копии — часть copy:, раннер не запущен', () => {
		walk(
			{
				files: { 'README.md': '# x\n' },
				tools: [markdownlintTool],
				env: { TMPDIR: '/nonexistent' },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([
					{
						name: 'markdownlint-cli2',
						part: {
							unavailable: expect.stringMatching(
								/^copy: ENOENT: no such file or directory, mkdtemp '\/nonexistent\/stack-gitleaks-[A-Za-z0-9]{6}'$/,
							),
						},
					},
				]);
				expect(calls.map(keyOf)).toStrictEqual([GIT]);
			},
		);
	});
});
