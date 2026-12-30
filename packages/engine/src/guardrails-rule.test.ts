import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { parsePins } from './canon.ts';
import { gitleaksDirArgv } from './guardrails-gitleaks.ts';
import type { GuardrailTool, GuardrailViolation } from './guardrails-list.ts';
import { checkGuardrails, guardrailsGroup, guardrailsNotes } from './guardrails-rule.ts';
import type { FollowPart } from './guardrails-tool.ts';
import type { GuardrailsOutcome, ToolPart } from './guardrails-walk.ts';
import { loadRepo } from './repo.ts';
import { fakeGuardrailRunner, groupContext, repoDir, ROOT, testCanon } from './testkit.ts';
import { TEST_RENOVATE_PRESET } from './testkit-sources.ts';

const viol = (
	tool: GuardrailViolation['tool'],
	path: string,
	line: number,
	rule = 'r',
): GuardrailViolation => ({ tool, rule, path, line, message: `m ${path}:${line}` });

const NO_FILES = { skipped: 'no files' } as const;

test('checkGuardrails: order is tool, path, line; target without :0, message with tool and rule', () => {
	const outcome: GuardrailsOutcome<GuardrailTool> = {
		tools: [
			{
				name: 'actionlint',
				part: {
					version: '1.7.12',
					files: 2,
					violations: [
						viol('actionlint', '.github/workflows/b.yml', 2, 'expression'),
						viol('actionlint', '.github/workflows/a.yml', 8, 'expression'),
						viol('actionlint', '.github/workflows/a.yml', 3, 'syntax-check'),
						viol('actionlint', '.github/workflows/a.yml', 0, 'shellcheck'),
					],
				},
			},
			{
				name: 'shellcheck',
				part: {
					version: '0.11.0',
					files: 2,
					violations: [
						viol('shellcheck', 'z.sh', 1, 'SC2086'),
						viol('shellcheck', 'a.sh', 5, 'SC2046'),
					],
				},
			},
			{
				name: 'gitleaks',
				part: {
					version: '8.30.1',
					files: 4,
					violations: [viol('gitleaks', 'src/b.ts', 2, 'eth-private-key-no-prefix')],
				},
			},
			{ name: 'hadolint', part: NO_FILES },
			{ name: 'markdownlint-cli2', part: NO_FILES },
			{ name: 'yamllint', part: NO_FILES },
		],
		steps: [{ label: 'gitleaks commits', part: NO_FILES }],
	};
	const got = checkGuardrails(outcome);
	expect(got).toStrictEqual([
		{
			code: 'guardrails-violation',
			target: '.github/workflows/a.yml',
			message: 'actionlint shellcheck: m .github/workflows/a.yml:0',
		},
		{
			code: 'guardrails-violation',
			target: '.github/workflows/a.yml:3',
			message: 'actionlint syntax-check: m .github/workflows/a.yml:3',
		},
		{
			code: 'guardrails-violation',
			target: '.github/workflows/a.yml:8',
			message: 'actionlint expression: m .github/workflows/a.yml:8',
		},
		{
			code: 'guardrails-violation',
			target: '.github/workflows/b.yml:2',
			message: 'actionlint expression: m .github/workflows/b.yml:2',
		},
		{ code: 'guardrails-violation', target: 'a.sh:5', message: 'shellcheck SC2046: m a.sh:5' },
		{ code: 'guardrails-violation', target: 'z.sh:1', message: 'shellcheck SC2086: m z.sh:1' },
		{
			code: 'guardrails-violation',
			target: 'src/b.ts:2',
			message: 'gitleaks eth-private-key-no-prefix: m src/b.ts:2',
		},
	]);
	expect(got).toHaveLength(7);
});

test('checkGuardrails: the order of findings is the order of the outcome parts', () => {
	const outcome: GuardrailsOutcome<GuardrailTool> = {
		tools: [
			{
				name: 'gitleaks',
				part: { version: '8.30.1', files: 1, violations: [viol('gitleaks', 'a.env', 1)] },
			},
			{ name: 'hadolint', part: NO_FILES },
			{ name: 'markdownlint-cli2', part: NO_FILES },
			{ name: 'yamllint', part: NO_FILES },
			{
				name: 'shellcheck',
				part: { version: '0.11.0', files: 1, violations: [viol('shellcheck', 'a.sh', 1)] },
			},
			{
				name: 'actionlint',
				part: {
					version: '1.7.12',
					files: 1,
					violations: [viol('actionlint', '.github/workflows/a.yml', 1)],
				},
			},
		],
		steps: [{ label: 'gitleaks commits', part: NO_FILES }],
	};
	expect(checkGuardrails(outcome).map((f) => f.target)).toStrictEqual([
		'a.env:1',
		'a.sh:1',
		'.github/workflows/a.yml:1',
	]);
});

test('checkGuardrails: unavailability of the whole group, of a part, and skipped', () => {
	expect(checkGuardrails({ unavailable: 'fatal: not a git repository' })).toStrictEqual([
		{
			code: 'guardrails-unavailable',
			target: 'git ls-files',
			message: 'fatal: not a git repository',
		},
	]);
	expect(
		checkGuardrails({
			tools: [
				{ name: 'actionlint', part: NO_FILES },
				{ name: 'shellcheck', part: { unavailable: '.prototools has no shellcheck pin' } },
				{ name: 'gitleaks', part: NO_FILES },
				{ name: 'hadolint', part: NO_FILES },
				{ name: 'markdownlint-cli2', part: NO_FILES },
				{ name: 'yamllint', part: NO_FILES },
			],
			steps: [{ label: 'gitleaks commits', part: NO_FILES }],
		}),
	).toStrictEqual([
		{
			code: 'guardrails-unavailable',
			target: 'shellcheck',
			message: '.prototools has no shellcheck pin',
		},
	]);
	expect(
		checkGuardrails({
			tools: [
				{ name: 'actionlint', part: { unavailable: 'gone' } },
				{ name: 'shellcheck', part: NO_FILES },
				{ name: 'gitleaks', part: { unavailable: 'no gl' } },
				{ name: 'hadolint', part: NO_FILES },
				{ name: 'markdownlint-cli2', part: NO_FILES },
				{ name: 'yamllint', part: NO_FILES },
			],
			steps: [{ label: 'gitleaks commits', part: NO_FILES }],
		}),
	).toStrictEqual([
		{ code: 'guardrails-unavailable', target: 'actionlint', message: 'gone' },
		{ code: 'guardrails-unavailable', target: 'gitleaks', message: 'no gl' },
	]);
	expect(
		checkGuardrails({
			tools: [
				{ name: 'actionlint', part: NO_FILES },
				{ name: 'shellcheck', part: NO_FILES },
				{ name: 'gitleaks', part: NO_FILES },
				{ name: 'hadolint', part: NO_FILES },
				{ name: 'markdownlint-cli2', part: NO_FILES },
				{ name: 'yamllint', part: NO_FILES },
			],
			steps: [{ label: 'gitleaks commits', part: NO_FILES }],
		}),
	).toStrictEqual([]);
	expect(
		checkGuardrails({
			tools: [
				{ name: 'actionlint', part: { version: '1.7.12', files: 1, violations: [] } },
				{ name: 'shellcheck', part: { version: '0.11.0', files: 1, violations: [] } },
				{ name: 'gitleaks', part: { version: '8.30.1', files: 1, violations: [] } },
				{ name: 'hadolint', part: NO_FILES },
				{ name: 'markdownlint-cli2', part: NO_FILES },
				{ name: 'yamllint', part: NO_FILES },
			],
			steps: [{ label: 'gitleaks commits', part: NO_FILES }],
		}),
	).toStrictEqual([]);
});

test('guardrailsNotes: one line per tool in the order of GUARDRAIL_TOOLS', () => {
	expect(
		guardrailsNotes({
			tools: [
				{
					name: 'actionlint',
					part: {
						version: '1.7.12',
						files: 1,
						violations: [viol('actionlint', 'a.yml', 1), viol('actionlint', 'a.yml', 2)],
					},
				},
				{ name: 'shellcheck', part: NO_FILES },
				{
					name: 'gitleaks',
					part: { version: '8.30.1', files: 5, violations: [viol('gitleaks', 'a.env', 1)] },
				},
				{ name: 'hadolint', part: NO_FILES },
				{ name: 'markdownlint-cli2', part: NO_FILES },
				{ name: 'yamllint', part: NO_FILES },
			],
			steps: [{ label: 'gitleaks commits', part: NO_FILES }],
		}),
	).toStrictEqual([
		'guardrails actionlint 1.7.12: 1 file(s), 2 finding(s)',
		'guardrails shellcheck: skipped (no files)',
		'guardrails gitleaks 8.30.1: 5 file(s), 1 finding(s)',
		'guardrails hadolint: skipped (no files)',
		'guardrails markdownlint-cli2: skipped (no files)',
		'guardrails yamllint: skipped (no files)',
		'guardrails gitleaks commits: skipped (no files)',
	]);
	expect(
		guardrailsNotes({
			tools: [
				{ name: 'actionlint', part: NO_FILES },
				{ name: 'shellcheck', part: { version: '0.11.0', files: 3, violations: [] } },
				{ name: 'gitleaks', part: NO_FILES },
				{ name: 'hadolint', part: NO_FILES },
				{ name: 'markdownlint-cli2', part: NO_FILES },
				{ name: 'yamllint', part: NO_FILES },
			],
			steps: [{ label: 'gitleaks commits', part: NO_FILES }],
		}),
	).toStrictEqual([
		'guardrails actionlint: skipped (no files)',
		'guardrails shellcheck 0.11.0: 3 file(s), 0 finding(s)',
		'guardrails gitleaks: skipped (no files)',
		'guardrails hadolint: skipped (no files)',
		'guardrails markdownlint-cli2: skipped (no files)',
		'guardrails yamllint: skipped (no files)',
		'guardrails gitleaks commits: skipped (no files)',
	]);
	expect(
		guardrailsNotes({
			tools: [
				{ name: 'actionlint', part: NO_FILES },
				{ name: 'shellcheck', part: { unavailable: 'x' } },
				{ name: 'gitleaks', part: NO_FILES },
				{ name: 'hadolint', part: NO_FILES },
				{ name: 'markdownlint-cli2', part: NO_FILES },
				{ name: 'yamllint', part: NO_FILES },
			],
			steps: [{ label: 'gitleaks commits', part: NO_FILES }],
		}),
	).toStrictEqual([
		'guardrails actionlint: skipped (no files)',
		'guardrails shellcheck: unavailable',
		'guardrails gitleaks: skipped (no files)',
		'guardrails hadolint: skipped (no files)',
		'guardrails markdownlint-cli2: skipped (no files)',
		'guardrails yamllint: skipped (no files)',
		'guardrails gitleaks commits: skipped (no files)',
	]);
	expect(guardrailsNotes({ unavailable: 'x' })).toStrictEqual([]);
});

test('guardrailsGroup: the repo .prototools reaches the walk, findings and notes are in the report', () => {
	// The canon manages .prototools, so the loader reads it; the pins come from the repository file.
	const gitleaksPin = parsePins(readFileSync(join(ROOT, '.prototools'), 'utf8')).gitleaks;
	const prototools = `shellcheck = "0.11.0"\ngitleaks = "${gitleaksPin}"\n`;
	const owned = testCanon({
		rules: ['guardrails'],
		files: [{ dest: '.prototools', content: prototools }],
	});
	const root = repoDir({
		'renovate.json5': `{ extends: ['${TEST_RENOVATE_PRESET}'] }\n`,
		'.prototools': prototools,
		'a.sh': 'echo $x\n',
	});
	const runner = fakeGuardrailRunner({
		'git ls-files -z': { code: 0, out: '.prototools\0a.sh\0', err: '' },
		'/x/sc --version': { code: 0, out: 'version: 0.11.0\n', err: '' },
		'/x/gl version': { code: 0, out: `${gitleaksPin}\n`, err: '' },
		[`/x/gl ${gitleaksDirArgv().join(' ')}`]: { code: 0, out: '[]', err: '' },
		'/x/sc -f json1 -- a.sh': {
			code: 1,
			err: '',
			out: JSON.stringify({
				comments: [
					{
						file: 'a.sh',
						line: 1,
						endLine: 1,
						column: 6,
						endColumn: 8,
						level: 'warning',
						code: 2086,
						message: 'quote',
						fix: null,
					},
				],
			}),
		},
	});
	const report = guardrailsGroup(
		groupContext(loadRepo(root, owned), {
			repoRoot: root,
			env: { SHELLCHECK_BIN: '/x/sc', GITLEAKS_BIN: '/x/gl' },
		}),
		runner.run,
	);
	expect(report.findings).toStrictEqual([
		{ code: 'guardrails-violation', target: 'a.sh:1', message: 'shellcheck SC2086: quote' },
	]);
	expect(report.notes).toStrictEqual([
		'guardrails actionlint: skipped (no files)',
		'guardrails shellcheck 0.11.0: 1 file(s), 1 finding(s)',
		`guardrails gitleaks ${gitleaksPin}: 2 file(s), 0 finding(s)`,
		'guardrails hadolint: skipped (no files)',
		'guardrails markdownlint-cli2: skipped (no files)',
		'guardrails yamllint: skipped (no files)',
		'guardrails gitleaks commits: skipped (no --base outside GitHub Actions)',
	]);
	expect(runner.calls).toHaveLength(5);
});

describe('findings and notes of the gitleaks commits step', () => {
	const RULE = 'eth-private-key-no-prefix';
	const DESCRIPTION = 'Ethereum private key (32 bytes hex, with or without 0x prefix)';
	const TOOL = { version: '8.30.1', files: 1, violations: [] };
	const outcome = (
		gitleaks: ToolPart<GuardrailTool>,
		part: FollowPart<GuardrailTool>,
	): GuardrailsOutcome<GuardrailTool> => ({
		tools: [
			{ name: 'actionlint', part: NO_FILES },
			{ name: 'shellcheck', part: NO_FILES },
			{ name: 'gitleaks', part: gitleaks },
			{ name: 'hadolint', part: NO_FILES },
			{ name: 'markdownlint-cli2', part: NO_FILES },
			{ name: 'yamllint', part: NO_FILES },
		],
		steps: [{ label: 'gitleaks commits', part }],
	});
	const gl = (path: string, line: number, message: string): GuardrailViolation => ({
		tool: 'gitleaks',
		rule: RULE,
		path,
		line,
		message,
	});

	test('step violations follow tool findings, ordered by path and line', () => {
		const got = outcome(
			{ ...TOOL, violations: [gl('z.ts', 1, 'in tree')] },
			{
				heading: 'abcdefabcdef..HEAD',
				violations: [
					gl('b.ts', 2, `${DESCRIPTION} (commit 111111111111)`),
					gl('a.ts', 9, 'x'),
					gl('b.ts', 1, 'y'),
				],
			},
		);
		expect(checkGuardrails(got)).toStrictEqual([
			{ code: 'guardrails-violation', target: 'z.ts:1', message: `gitleaks ${RULE}: in tree` },
			{ code: 'guardrails-violation', target: 'a.ts:9', message: `gitleaks ${RULE}: x` },
			{ code: 'guardrails-violation', target: 'b.ts:1', message: `gitleaks ${RULE}: y` },
			{
				code: 'guardrails-violation',
				target: 'b.ts:2',
				message: `gitleaks ${RULE}: ${DESCRIPTION} (commit 111111111111)`,
			},
		]);
		expect(guardrailsNotes(got).at(-1)).toBe(
			'guardrails gitleaks commits abcdefabcdef..HEAD: 3 finding(s)',
		);
	});

	test('an unavailable step gives one guardrails-unavailable finding and a note', () => {
		const got = outcome(TOOL, { unavailable: 'ERR boom' });
		expect(checkGuardrails(got)).toStrictEqual([
			{ code: 'guardrails-unavailable', target: 'gitleaks commits', message: 'ERR boom' },
		]);
		expect(guardrailsNotes(got).at(-1)).toBe('guardrails gitleaks commits: unavailable');
	});

	test('a skipped step gives no findings, a note with the reason', () => {
		const got = outcome(TOOL, { skipped: 'not a pull request' });
		expect(checkGuardrails(got)).toStrictEqual([]);
		expect(guardrailsNotes(got)).toStrictEqual([
			'guardrails actionlint: skipped (no files)',
			'guardrails shellcheck: skipped (no files)',
			'guardrails gitleaks 8.30.1: 1 file(s), 0 finding(s)',
			'guardrails hadolint: skipped (no files)',
			'guardrails markdownlint-cli2: skipped (no files)',
			'guardrails yamllint: skipped (no files)',
			'guardrails gitleaks commits: skipped (not a pull request)',
		]);
	});

	test('zero findings in the range give a note with the range', () => {
		const got = outcome(TOOL, { heading: 'abcdefabcdef..HEAD', violations: [] });
		expect(checkGuardrails(got)).toStrictEqual([]);
		expect(guardrailsNotes(got).at(-1)).toBe(
			'guardrails gitleaks commits abcdefabcdef..HEAD: 0 finding(s)',
		);
	});
});
