import { fileURLToPath } from 'node:url';

import { markdownFiles } from './guardrails-files.ts';
import {
	failureReason,
	type GuardrailRun,
	type GuardrailToolModule,
	type ToolViolation,
	type Unavailable,
} from './guardrails-tool.ts';

// The fields of a markdownlint-cli2 result that the runner prints (errorContext and fixInfo are not).
export interface MarkdownlintResult {
	fileName: string;
	lineNumber: number;
	ruleNames: string[];
	ruleDescription: string;
	errorDetail: string | null;
	severity: string;
}

// The runner's report: the return code of main, a flag that the formatter was called (without it "no results" is not
// "clean"), results in markdownlint-cli2 order.
export interface MarkdownlintReport {
	version: string;
	code: number;
	formatted: boolean;
	results: MarkdownlintResult[];
}

// The runner is an engine script: markdownlint-cli2 is called as a library, to disable `fix` and get the
// results as a structure. It runs under the same bun as the command itself.
export const MARKDOWNLINT_RUNNER = fileURLToPath(new URL('./markdownlint-run.ts', import.meta.url));

// An empty bun config for the runner: `--config=` replaces the bunfig of the copy, and its `preload` is not executed
// (only the form with `=` and an absolute path to an existing file works: `-c` and `--config <file>` have no effect).
export const MARKDOWNLINT_BUNFIG = fileURLToPath(
	new URL('./markdownlint-run.bunfig.toml', import.meta.url),
);

// `--no-install`: the copy has no node_modules, and bun's auto-install would download a customRules package from npm
// instead of the exception that yields unavailability.
export function markdownlintCommand(): { cmd: string; argv: string[] } {
	return {
		cmd: process.execPath,
		argv: ['--no-install', `--config=${MARKDOWNLINT_BUNFIG}`, MARKDOWNLINT_RUNNER],
	};
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isResult(v: unknown): v is MarkdownlintResult {
	return (
		isRecord(v) &&
		typeof v.fileName === 'string' &&
		typeof v.lineNumber === 'number' &&
		Array.isArray(v.ruleNames) &&
		v.ruleNames.length > 0 &&
		v.ruleNames.every((n) => typeof n === 'string') &&
		typeof v.ruleDescription === 'string' &&
		(v.errorDetail === null || typeof v.errorDetail === 'string') &&
		typeof v.severity === 'string'
	);
}

function isReport(v: unknown): v is MarkdownlintReport {
	return (
		isRecord(v) &&
		typeof v.version === 'string' &&
		typeof v.code === 'number' &&
		typeof v.formatted === 'boolean' &&
		Array.isArray(v.results) &&
		v.results.every(isResult)
	);
}

// Parsing the runner's report. A finding is every result, `warning` too: a rule of severity warning
// gives code 0, but there is a result. Anything but "code 0 or 1 with a report of results" is unavailability.
export function parseMarkdownlint(
	run: GuardrailRun,
): { version: string; violations: ToolViolation<'markdownlint-cli2'>[] } | Unavailable {
	if (run.code !== 0) return { unavailable: failureReason(run) };
	let body: unknown;
	try {
		body = JSON.parse(run.out);
	} catch {
		return { unavailable: 'output is not JSON' };
	}
	if (!isReport(body)) return { unavailable: 'output has an unexpected shape: report' };
	if (body.code === 2) {
		return { unavailable: 'no globs: the markdownlint-cli2 config is missing or lists none' };
	}
	if (body.code !== 0 && body.code !== 1) {
		return { unavailable: `markdownlint-cli2 returned ${body.code}` };
	}
	if (!body.formatted) return { unavailable: 'markdownlint-cli2 did not report results' };
	const errors = body.results.some((r) => r.severity === 'error');
	if (body.code === 1 && !errors) {
		return { unavailable: 'markdownlint-cli2 exited with 1 and reported nothing' };
	}
	if (body.code === 0 && errors) {
		return { unavailable: 'markdownlint-cli2 exited with 0 and reported an error' };
	}
	return {
		version: body.version,
		violations: body.results.map((r) => ({
			tool: 'markdownlint-cli2',
			rule: r.ruleNames[0] ?? '',
			path: r.fileName,
			line: r.lineNumber,
			message: r.errorDetail ? `${r.ruleDescription} [${r.errorDetail}]` : r.ruleDescription,
		})),
	};
}

// The engine's runner under bun: the binary is bun itself, the version in the note comes from the runner's report; the
// file count in the note is the number of candidates (*.md, *.mdx), not of files left after ignores.
export const markdownlintTool = {
	name: 'markdownlint-cli2',
	files: ({ files }) => markdownFiles(files),
	binary: { command: () => markdownlintCommand().cmd },
	place: 'copy',
	argv: () => markdownlintCommand().argv,
	parse: parseMarkdownlint,
} satisfies GuardrailToolModule<'markdownlint-cli2'>;
