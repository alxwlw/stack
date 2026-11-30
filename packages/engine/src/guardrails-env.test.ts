import { join, resolve } from 'node:path';

import { expect, test } from 'bun:test';

import { actionlintArgv } from './guardrails-actionlint.ts';
import { gitleaksDirArgv, gitleaksGitArgv } from './guardrails-gitleaks.ts';
import { hadolintArgv } from './guardrails-hadolint.ts';
import { markdownlintCommand, type MarkdownlintReport } from './guardrails-markdownlint.ts';
import { shellcheckArgv } from './guardrails-shellcheck.ts';
import { type GuardrailRun } from './guardrails-tool.ts';
import { yamllintArgv } from './guardrails-yamllint.ts';
import { fakeGuardrailRunner, type GuardrailRow, repoDir, withTmpRoot } from './testkit.ts';
import { readGuardrails } from './testkit-guardrails-legacy.ts';

const ok = (out: string): GuardrailRun => ({ code: 0, out, err: '' });
const key = (cmd: string, argv: string[]) => [cmd, ...argv].join(' ');

const PROTOTOOLS = [
	'actionlint = "1.7.12"',
	'shellcheck = "0.11.0"',
	'gitleaks = "8.30.1"',
	'hadolint = "2.12.0"',
	'uv = "0.5.0"',
	'',
].join('\n');
const SHA = 'ab'.repeat(20);
const WORKFLOW = '.github/workflows/a.yml';
const FILES = [WORKFLOW, 'a.sh', 'Dockerfile', 'README.md', 'a.yaml', '.yamllint'];

// Окружение прогона: SHELLCHECK_BIN не задан, значит, в журнале будет `proto bin shellcheck`.
const RUN_ENV = {
	PATH: '/usr/bin:/bin',
	HOME: '/home/run',
	ACTIONLINT_BIN: '/x/actionlint',
	GITLEAKS_BIN: '/x/gitleaks',
	HADOLINT_BIN: '/x/hadolint',
	UV_BIN: '/x/uv',
	HADOLINT_IGNORE: 'DL3000',
	SHELLCHECK_OPTS: '-x',
	GITLEAKS_CONFIG: 'a',
	GITLEAKS_CONFIG_TOML: 'b',
	YAMLLINT_CONFIG_FILE: 'c',
	UV_OFFLINE: '1',
	GIT_CONFIG_COUNT: '1',
	GIT_CONFIG_KEY_0: 'acme.key',
	GIT_CONFIG_VALUE_0: 'x',
};

// Окружение каждого запуска: вычищенного нет (HADOLINT_BIN тоже), UV_* на месте, пять нейтральных пар.
const LAUNCH_ENV = {
	PATH: '/usr/bin:/bin',
	HOME: '/home/run',
	ACTIONLINT_BIN: '/x/actionlint',
	GITLEAKS_BIN: '/x/gitleaks',
	UV_BIN: '/x/uv',
	UV_OFFLINE: '1',
	GIT_CONFIG_COUNT: '6',
	GIT_CONFIG_KEY_0: 'acme.key',
	GIT_CONFIG_VALUE_0: 'x',
	GIT_CONFIG_KEY_1: 'color.ui',
	GIT_CONFIG_VALUE_1: 'never',
	GIT_CONFIG_KEY_2: 'color.diff',
	GIT_CONFIG_VALUE_2: 'never',
	GIT_CONFIG_KEY_3: 'format.pretty',
	GIT_CONFIG_VALUE_3: 'medium',
	GIT_CONFIG_KEY_4: 'log.date',
	GIT_CONFIG_VALUE_4: 'default',
	GIT_CONFIG_KEY_5: 'log.abbrevCommit',
	GIT_CONFIG_VALUE_5: 'false',
};

function table(root: string): Record<string, GuardrailRow> {
	const report: MarkdownlintReport = { version: '9.8.7', code: 0, formatted: true, results: [] };
	const md = markdownlintCommand();
	const rows: Record<string, GuardrailRow> = {
		[key('proto', ['bin', 'shellcheck'])]: ok('/p/sc\n'),
		[key('git', ['ls-files', '-z'])]: ok(FILES.map((f) => `${f}\0`).join('')),
		[key('/p/sc', ['--version'])]: ok('ShellCheck\nversion: 0.11.0\n'),
		[key('/x/actionlint', ['-version'])]: ok('1.7.12\nbuilt\n'),
		[key('/x/gitleaks', ['version'])]: ok('8.30.1\n'),
		[key('/x/hadolint', ['--version'])]: ok('Haskell Dockerfile Linter 2.12.0\n'),
		[key('/x/uv', ['--version'])]: ok('uv 0.5.0 (abc 2026-01-01)\n'),
		[key('/p/sc', shellcheckArgv(['a.sh']))]: ok('{"comments":[]}'),
		[key('/x/actionlint', actionlintArgv('/p/sc', [WORKFLOW]))]: ok(''),
		[key('/x/gitleaks', gitleaksDirArgv())]: ok('[]'),
		[key('git', ['merge-base', 'origin/main', 'HEAD'])]: ok(`${SHA}\n`),
		[key('/x/gitleaks', gitleaksGitArgv(resolve(root), `${SHA}..HEAD`, false))]: ok('[]'),
		[key('/x/hadolint', hadolintArgv(['Dockerfile']))]: ok('[]'),
		[key(md.cmd, md.argv)]: ok(JSON.stringify(report)),
		[key('/x/uv', yamllintArgv('.yamllint'))]: ok(''),
	};
	return rows;
}

test('окружение каждого запуска — прежнее', () => {
	const root = repoDir(Object.fromEntries(FILES.map((f) => [f, 'x\n'])));
	const fake = fakeGuardrailRunner(table(root));
	withTmpRoot((dir) => {
		const out = readGuardrails(
			root,
			PROTOTOOLS,
			{ run: fake.run, env: { ...RUN_ENV, TMPDIR: dir } },
			{ base: 'origin/main' },
		);
		if ('unavailable' in out) throw new Error(out.unavailable);
		for (const [name, part] of Object.entries(out.tools)) {
			expect(part, name).not.toHaveProperty('unavailable');
			expect(part, name).not.toHaveProperty('skipped');
		}
		expect(out.commits).toHaveProperty('range', `${SHA.slice(0, 12)}..HEAD`);
		// Вызовы журнала — ровно строки таблицы (порядок проверяют тесты читателя).
		expect(fake.calls.map((c) => key(c.cmd, c.argv)).sort()).toStrictEqual(
			Object.keys(table(root)).sort(),
		);
		const hadolintCalls = fake.calls.filter((c) => c.cmd === '/x/hadolint' && c.argv[0] === '-f');
		expect(hadolintCalls).toHaveLength(1);
		for (const call of fake.calls) {
			if (call === hadolintCalls[0]) {
				const h = call.env.HOME;
				expect(typeof h).toBe('string');
				expect(h).not.toBe('/home/run');
				expect(h).toStartWith(join(dir, 'stack-home-'));
				expect(call.env).toStrictEqual({ ...LAUNCH_ENV, TMPDIR: dir, HOME: h, XDG_CONFIG_HOME: h });
			} else {
				expect(call.env).toStrictEqual({ ...LAUNCH_ENV, TMPDIR: dir });
			}
		}
	});
});

test('HADOLINT_BIN окружения прогона находит hadolint без `proto bin`', () => {
	const root = repoDir(Object.fromEntries(FILES.map((f) => [f, 'x\n'])));
	const fake = fakeGuardrailRunner(table(root));
	const out = readGuardrails(
		root,
		PROTOTOOLS,
		{ run: fake.run, env: RUN_ENV },
		{ base: 'origin/main' },
	);
	if ('unavailable' in out) throw new Error(out.unavailable);
	const keys = fake.calls.map((c) => key(c.cmd, c.argv));
	expect(keys).toContain(key('/x/hadolint', ['--version']));
	expect(keys).not.toContain(key('proto', ['bin', 'hadolint']));
	expect(out.tools.hadolint).toMatchObject({ version: '2.12.0' });
	for (const call of fake.calls) expect(call.env).not.toHaveProperty('HADOLINT_BIN');
});
