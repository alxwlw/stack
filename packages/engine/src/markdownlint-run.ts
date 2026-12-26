// The markdownlint-cli2 runner for the guardrails group: started as a bun process in the directory of the copy of
// the tracked files (cwd), prints one line of MarkdownlintReport JSON to stdout. `fix: false` also overrides a
// `"fix": true` in the repository's config (otherwise the files would be rewritten and the code would be 0).
// The option that disables module imports is not set: with it string customRules silently drop out, that is,
// "clean"; without it a rule package missing from the copy makes main throw, that is, unavailability.
// When main throws: its message goes to stderr, the process code is 2, stdout is empty.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type LintResult, main } from 'markdownlint-cli2';

import type { MarkdownlintReport, MarkdownlintResult } from './guardrails-markdownlint.ts';

const collected: MarkdownlintResult[] = [];
let formatted = false;

function collect(options: { results: LintResult[] }): void {
	formatted = true;
	for (const r of options.results) {
		collected.push({
			fileName: r.fileName,
			lineNumber: r.lineNumber,
			ruleNames: r.ruleNames,
			ruleDescription: r.ruleDescription,
			errorDetail: r.errorDetail,
			severity: r.severity,
		});
	}
}

function packageVersion(): string {
	const dir = dirname(fileURLToPath(import.meta.resolve('markdownlint-cli2')));
	const manifest: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	if (
		typeof manifest !== 'object' ||
		manifest === null ||
		!('version' in manifest) ||
		typeof manifest.version !== 'string'
	) {
		throw new Error('markdownlint-cli2 package.json has no version');
	}
	return manifest.version;
}

try {
	const code = await main({
		directory: process.cwd(),
		argv: [],
		logMessage: () => {},
		logError: (message: string) => {
			process.stderr.write(`${message}\n`);
		},
		optionsOverride: { fix: false, outputFormatters: [[collect]] },
	});
	const report: MarkdownlintReport = {
		version: packageVersion(),
		code,
		formatted,
		results: collected,
	};
	process.stdout.write(`${JSON.stringify(report)}\n`);
} catch (error) {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 2;
}
