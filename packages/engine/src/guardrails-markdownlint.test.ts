import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { markdownFiles } from './guardrails-files.ts';
import {
	MARKDOWNLINT_BUNFIG,
	MARKDOWNLINT_RUNNER,
	markdownlintCommand,
	type MarkdownlintReport,
	type MarkdownlintResult,
	markdownlintTool,
	parseMarkdownlint,
} from './guardrails-markdownlint.ts';
import { type GuardrailRun } from './guardrails-tool.ts';

const result = (over: Partial<MarkdownlintResult> = {}): MarkdownlintResult => ({
	fileName: 'README.md',
	lineNumber: 3,
	ruleNames: ['MD040', 'fenced-code-language'],
	ruleDescription: 'Fenced code blocks should have a language specified',
	errorDetail: null,
	severity: 'error',
	...over,
});

const report = (over: Partial<MarkdownlintReport> = {}): MarkdownlintReport => ({
	version: '9.8.7',
	code: 1,
	formatted: true,
	results: [result({ errorDetail: 'Context: "```"' })],
	...over,
});

const run = (body: unknown, over: Partial<GuardrailRun> = {}): GuardrailRun => ({
	code: 0,
	out: typeof body === 'string' ? body : `${JSON.stringify(body)}\n`,
	err: '',
	...over,
});

describe('команда, файлы', () => {
	test('markdownlintCommand: bun-процесс с раннером stack, файл раннера существует', () => {
		expect(markdownlintCommand()).toStrictEqual({
			cmd: process.execPath,
			argv: ['--no-install', `--config=${MARKDOWNLINT_BUNFIG}`, MARKDOWNLINT_RUNNER],
		});
		expect(existsSync(MARKDOWNLINT_BUNFIG)).toBe(true);
		expect(isAbsolute(MARKDOWNLINT_BUNFIG)).toBe(true);
		expect(MARKDOWNLINT_RUNNER.endsWith('/markdownlint-run.ts')).toBe(true);
		expect(existsSync(MARKDOWNLINT_RUNNER)).toBe(true);
	});

	test('markdownFiles: .md и .mdx по basename, регистр важен, порядок входа', () => {
		expect(markdownFiles(['a.md', 'b/c.mdx', 'd.MD', 'e.md.bak', 'f.markdown'])).toStrictEqual([
			'a.md',
			'b/c.mdx',
		]);
	});
});

describe('parseMarkdownlint', () => {
	test('результат error: правило — первое имя, сообщение с деталью в скобках', () => {
		expect(parseMarkdownlint(run(report()))).toStrictEqual({
			version: '9.8.7',
			violations: [
				{
					tool: 'markdownlint-cli2',
					rule: 'MD040',
					path: 'README.md',
					line: 3,
					message: 'Fenced code blocks should have a language specified [Context: "```"]',
				},
			],
		});
	});

	test('errorDetail null — сообщение без скобок', () => {
		const parsed = parseMarkdownlint(run(report({ results: [result({ lineNumber: 7 })] })));
		expect(parsed).toMatchObject({
			violations: [{ line: 7, message: 'Fenced code blocks should have a language specified' }],
		});
	});

	test('результат warning при коде 0 — находка', () => {
		const parsed = parseMarkdownlint(
			run(report({ code: 0, results: [result({ severity: 'warning', fileName: 'w.md' })] })),
		);
		expect(parsed).toMatchObject({ violations: [{ rule: 'MD040', path: 'w.md', line: 3 }] });
	});

	test('нет результатов и код 0 — пустой список, порядок результатов сохранён', () => {
		expect(parseMarkdownlint(run(report({ code: 0, results: [] })))).toStrictEqual({
			version: '9.8.7',
			violations: [],
		});
		const two = report({
			results: [result({ fileName: 'b.md', lineNumber: 5 }), result({ fileName: 'a.md' })],
		});
		const parsed = parseMarkdownlint(run(two));
		if ('unavailable' in parsed) throw new Error(parsed.unavailable);
		expect(parsed.violations.map((v) => `${v.path}:${v.line}`)).toStrictEqual(['b.md:5', 'a.md:3']);
	});

	test('код процесса не 0 — недоступность со строкой stderr', () => {
		const err =
			"Unable to use configuration file '/c/.markdownlint-cli2.jsonc'; Unable to parse JSONC content\n";
		expect(parseMarkdownlint(run('', { code: 2, err }))).toStrictEqual({
			unavailable:
				"Unable to use configuration file '/c/.markdownlint-cli2.jsonc'; Unable to parse JSONC content",
		});
		expect(parseMarkdownlint(run('', { code: 3 }))).toStrictEqual({ unavailable: 'exited with 3' });
	});

	test('stdout не JSON', () => {
		expect(parseMarkdownlint(run('garbage'))).toStrictEqual({ unavailable: 'output is not JSON' });
	});

	test('не та форма отчёта или результата', () => {
		const shape = { unavailable: 'output has an unexpected shape: report' };
		expect(parseMarkdownlint(run([]))).toStrictEqual(shape);
		expect(parseMarkdownlint(run({ ...report(), version: 1 }))).toStrictEqual(shape);
		expect(parseMarkdownlint(run({ ...report(), formatted: 'yes' }))).toStrictEqual(shape);
		expect(parseMarkdownlint(run({ ...report(), results: {} }))).toStrictEqual(shape);
		expect(
			parseMarkdownlint(run(report({ results: [{ ...result(), ruleNames: [] }] }))),
		).toStrictEqual(shape);
		expect(
			parseMarkdownlint(run(report({ results: [{ ...result(), lineNumber: '3' } as never] }))),
		).toStrictEqual(shape);
		expect(
			parseMarkdownlint(run(report({ results: [{ ...result(), errorDetail: 5 } as never] }))),
		).toStrictEqual(shape);
	});

	test('code 2 — нет globs', () => {
		expect(parseMarkdownlint(run(report({ code: 2, results: [] })))).toStrictEqual({
			unavailable: 'no globs: the markdownlint-cli2 config is missing or lists none',
		});
	});

	test('code вне 0, 1 и 2', () => {
		expect(parseMarkdownlint(run(report({ code: 3, results: [] })))).toStrictEqual({
			unavailable: 'markdownlint-cli2 returned 3',
		});
	});

	test('formatted false — отчёта о результатах нет', () => {
		expect(
			parseMarkdownlint(run(report({ formatted: false, code: 0, results: [] }))),
		).toStrictEqual({ unavailable: 'markdownlint-cli2 did not report results' });
	});

	test('несогласованность: код 1 без error и код 0 с error', () => {
		expect(parseMarkdownlint(run(report({ code: 1, results: [] })))).toStrictEqual({
			unavailable: 'markdownlint-cli2 exited with 1 and reported nothing',
		});
		expect(
			parseMarkdownlint(run(report({ code: 1, results: [result({ severity: 'warning' })] }))),
		).toStrictEqual({ unavailable: 'markdownlint-cli2 exited with 1 and reported nothing' });
		expect(parseMarkdownlint(run(report({ code: 0 })))).toStrictEqual({
			unavailable: 'markdownlint-cli2 exited with 0 and reported an error',
		});
	});
});

describe('markdownlintTool', () => {
	test('форма записи: бинарник — раннер без proto', () => {
		expect(markdownlintTool.name).toBe('markdownlint-cli2');
		expect(markdownlintTool.place).toBe('copy');
		expect(markdownlintTool.binary.command()).toBe(process.execPath);
		expect('proto' in markdownlintTool.binary).toBe(false);
	});

	test('argv — команда раннера, files — Markdown', () => {
		expect(markdownlintTool.argv()).toStrictEqual(markdownlintCommand().argv);
		expect(
			markdownlintTool.files({ root: '/r', files: ['a.md', 'b.txt', 'c/d.mdx'] }),
		).toStrictEqual(markdownFiles(['a.md', 'b.txt', 'c/d.mdx']));
		expect(markdownFiles(['a.md', 'b.txt', 'c/d.mdx'])).toStrictEqual(['a.md', 'c/d.mdx']);
	});
});
