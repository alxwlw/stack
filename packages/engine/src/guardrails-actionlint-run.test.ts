import { rmSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { actionlintArgv, actionlintTool } from './guardrails-actionlint.ts';
import { shellcheckArgv, shellcheckTool } from './guardrails-shellcheck.ts';
import type { GuardrailRun } from './guardrails-tool.ts';
import { walkGuardrails } from './guardrails-walk.ts';
import { fakeGuardrailRunner, gitRepo, isolateGitConfig, repoDir, withTmpRoot } from './testkit.ts';
import {
	cleanMade,
	keyOf,
	made,
	names,
	OK,
	parts,
	ROOT_PINS,
	rowKey,
	shellcheckJson,
	walk,
	walkReal,
} from './testkit-walk.ts';

afterAll(cleanMade);

const TOOLS = [actionlintTool, shellcheckTool];
// Probe outputs that the entries parse: version 1.2.3, as in the `walk` pins.
const PROBES = {
	actionlint: '1.2.3\ninstalled by downloading from release page\n',
	shellcheck: 'ShellCheck - shell script analysis tool\nversion: 1.2.3\nlicense: GPL\n',
};
const GIT = 'git ls-files -z';
const FIND_AL = rowKey('proto', ['bin', 'actionlint']);
const FIND_SC = rowKey('proto', ['bin', 'shellcheck']);
const PROBE_AL = rowKey('/bin/actionlint', actionlintTool.binary.versionArgv);
const PROBE_SC = rowKey('/bin/shellcheck', shellcheckTool.binary.versionArgv);
const WF = '.github/workflows/ci.yml';
const NO_FILES = { skipped: 'no files' } as const;
const tracked = (...paths: string[]): GuardrailRun => OK(paths.map((p) => `${p}\0`).join(''));
const toolsOf = (out: Parameters<typeof parts>[0]) => parts(out).tools;
const alRun = (set: string[], shellcheck: string | undefined = '/bin/shellcheck'): string =>
	rowKey('/bin/actionlint', actionlintArgv(shellcheck, set));
const scRun = (set: string[]): string => rowKey('/bin/shellcheck', shellcheckArgv(set));

describe('actionlint: run through the walk, with the shellcheck companion', () => {
	test('the journal holds only its own calls and the companion; shellcheck is not run, its part is skipped', () => {
		walk(
			{
				files: { [WF]: 'on: push\n' },
				tools: TOOLS,
				probes: PROBES,
				rows: { [alRun([WF])]: OK('') },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'actionlint', part: { version: '1.2.3', files: 1, violations: [] } },
					{ name: 'shellcheck', part: NO_FILES },
				]);
				expect(calls.map(keyOf)).toStrictEqual([
					GIT,
					FIND_AL,
					PROBE_AL,
					FIND_SC,
					PROBE_SC,
					'/bin/actionlint -format {{json .}} -shellcheck=/bin/shellcheck -pyflakes= .github/workflows/ci.yml',
				]);
			},
		);
	});

	test('a git file that is not on disk is not passed; shellcheck without scripts is skipped', () => {
		walk(
			{
				files: { [WF]: 'on: push\n' },
				tools: TOOLS,
				probes: PROBES,
				rows: {
					[GIT]: tracked(WF, '.github/workflows/gone.yml'),
					[alRun([WF])]: OK(''),
				},
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'actionlint', part: { version: '1.2.3', files: 1, violations: [] } },
					{ name: 'shellcheck', part: NO_FILES },
				]);
				expect(calls.map(keyOf)).toStrictEqual([
					GIT,
					FIND_AL,
					PROBE_AL,
					FIND_SC,
					PROBE_SC,
					'/bin/actionlint -format {{json .}} -shellcheck=/bin/shellcheck -pyflakes= .github/workflows/ci.yml',
				]);
			},
		);
	});

	test('companion unavailable: actionlint with -shellcheck=, the shellcheck part unavailable, the pin not read', () => {
		// The table has the shellcheck lookup and probe rows (pins), but .prototools has no pin: the call would be possible.
		walk(
			{
				files: { [WF]: 'on: push\n' },
				tools: TOOLS,
				pins: ['actionlint', 'shellcheck'],
				prototools: names('actionlint'),
				probes: PROBES,
				rows: { [alRun([WF], '')]: OK('') },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'actionlint', part: { version: '1.2.3', files: 1, violations: [] } },
					{ name: 'shellcheck', part: { unavailable: '.prototools has no shellcheck pin' } },
				]);
				expect(calls.map(keyOf)).toStrictEqual([
					GIT,
					FIND_AL,
					PROBE_AL,
					'/bin/actionlint -format {{json .}} -shellcheck= -pyflakes= .github/workflows/ci.yml',
				]);
			},
		);
	});

	test('no actionlint pin with scripts and a workflow: actionlint unavailable, shellcheck ran on the scripts', () => {
		const files = { 'a.sh': 'echo\n', 'scripts/b.bash': 'echo\n', [WF]: 'on: push\n' };
		walk(
			{
				files,
				tools: TOOLS,
				pins: ['actionlint', 'shellcheck'],
				prototools: names('shellcheck'),
				probes: PROBES,
				rows: { [scRun(['a.sh', 'scripts/b.bash'])]: shellcheckJson() },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'actionlint', part: { unavailable: '.prototools has no actionlint pin' } },
					{ name: 'shellcheck', part: { version: '1.2.3', files: 2, violations: [] } },
				]);
				expect(calls.map(keyOf)).toStrictEqual([
					GIT,
					FIND_SC,
					PROBE_SC,
					'/bin/shellcheck -f json1 -- a.sh scripts/b.bash',
				]);
			},
		);
	});

	test('a script only: actionlint skipped, neither looked up nor called; shellcheck ran', () => {
		walk(
			{
				files: { 'a.sh': 'echo $x\n' },
				tools: TOOLS,
				probes: PROBES,
				rows: { [scRun(['a.sh'])]: shellcheckJson(3) },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'actionlint', part: NO_FILES },
					{
						name: 'shellcheck',
						part: {
							version: '1.2.3',
							files: 1,
							violations: [
								{
									tool: 'shellcheck',
									rule: 'SC2086',
									path: 'a.sh',
									line: 3,
									message: 'quote at 3',
								},
							],
						},
					},
				]);
				expect(calls.map(keyOf)).toStrictEqual([
					GIT,
					FIND_SC,
					PROBE_SC,
					'/bin/shellcheck -f json1 -- a.sh',
				]);
			},
		);
	});

	test('two workflows: files 2, findings parsed', () => {
		const second = '.github/workflows/b.yaml';
		const set = ['.github/workflows/a.yml', second];
		const finding = [
			{ message: 'bad', filepath: second, line: 4, column: 1, kind: 'syntax-check' },
		];
		walk(
			{
				files: { [set[0] ?? '']: 'on: push\n', [second]: 'on: push\n' },
				tools: TOOLS,
				probes: PROBES,
				rows: { [alRun(set)]: { code: 1, out: JSON.stringify(finding), err: '' } },
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{
						name: 'actionlint',
						part: {
							version: '1.2.3',
							files: 2,
							violations: [
								{ tool: 'actionlint', rule: 'syntax-check', path: second, line: 4, message: 'bad' },
							],
						},
					},
					{ name: 'shellcheck', part: NO_FILES },
				]);
			},
		);
	});

	test('no .prototools with a workflow: both unavailable, one call (git), no lookup', () => {
		const dir = repoDir({ [WF]: 'on: push\n' });
		made.push(dir);
		const fake = fakeGuardrailRunner({
			[GIT]: tracked(WF),
			[FIND_AL]: OK('/bin/actionlint\n'),
			[PROBE_AL]: OK(PROBES.actionlint),
			[FIND_SC]: OK('/bin/shellcheck\n'),
			[PROBE_SC]: OK(PROBES.shellcheck),
			[alRun([WF])]: OK(''),
		});
		withTmpRoot((tmp) => {
			const out = walkGuardrails(TOOLS, {
				repoRoot: dir,
				prototools: undefined,
				port: { run: fake.run, env: { TMPDIR: tmp } },
				prBase: { base: 'origin/main' },
			});
			expect(toolsOf(out)).toStrictEqual([
				{ name: 'actionlint', part: { unavailable: '.prototools is missing' } },
				{ name: 'shellcheck', part: { unavailable: '.prototools is missing' } },
			]);
			expect(fake.calls.map(keyOf)).toStrictEqual([GIT]);
		});
	});

	test('no .prototools, a script only: shellcheck unavailable, unneeded actionlint skipped, one call (git)', () => {
		const dir = repoDir({ 'a.sh': 'echo\n' });
		made.push(dir);
		const fake = fakeGuardrailRunner({
			[GIT]: tracked('a.sh'),
			[FIND_AL]: OK('/bin/actionlint\n'),
			[PROBE_AL]: OK(PROBES.actionlint),
			[FIND_SC]: OK('/bin/shellcheck\n'),
			[PROBE_SC]: OK(PROBES.shellcheck),
			[scRun(['a.sh'])]: shellcheckJson(),
		});
		withTmpRoot((tmp) => {
			const out = walkGuardrails(TOOLS, {
				repoRoot: dir,
				prototools: undefined,
				port: { run: fake.run, env: { TMPDIR: tmp } },
				prBase: { base: 'origin/main' },
			});
			expect(toolsOf(out)).toStrictEqual([
				{ name: 'actionlint', part: NO_FILES },
				{ name: 'shellcheck', part: { unavailable: '.prototools is missing' } },
			]);
			expect(fake.calls.map(keyOf)).toStrictEqual([GIT]);
		});
	});

	test('SHELLCHECK_OPTS of the run reaches no launch, actionlint included', () => {
		walk(
			{
				files: { [WF]: 'on: push\n', 'a.sh': 'echo\n' },
				tools: TOOLS,
				probes: PROBES,
				env: { SHELLCHECK_OPTS: '-x', KEEP: 'kept' },
				rows: { [alRun([WF])]: OK(''), [scRun(['a.sh'])]: shellcheckJson() },
			},
			({ calls, tmp, env }) => {
				// The run environment has the variable, and the port calls do not see it.
				expect(env.SHELLCHECK_OPTS).toBe('-x');
				expect(calls.map(keyOf)).toStrictEqual([
					GIT,
					FIND_AL,
					PROBE_AL,
					FIND_SC,
					PROBE_SC,
					'/bin/actionlint -format {{json .}} -shellcheck=/bin/shellcheck -pyflakes= .github/workflows/ci.yml',
					'/bin/shellcheck -f json1 -- a.sh',
				]);
				expect(calls.map((c) => c.env)).toStrictEqual(
					calls.map(() => ({ TMPDIR: tmp, KEEP: 'kept' })),
				);
			},
		);
	});
});

describe('real actionlint', () => {
	const TIMEOUT = 30_000;
	const WORKFLOW = [
		'on: push',
		'jobs:',
		'  j:',
		'    runs-on: ubuntu-latest',
		'    steps:',
		'      - run: echo "${{ github.event.foo( }}"',
		'      - run: echo $FOO',
		'      - run: for f in $(ls ./*.txt); do echo "$f"; done',
		'      - run: |',
		'          arr=(a b)',
		'          echo $arr',
		'',
	].join('\n');
	const A = '.github/workflows/a.yml';
	const SPACED = '.github/workflows/b c.yml';
	const dirs: string[] = [];
	let restoreGit = (): void => {};
	beforeAll(() => {
		restoreGit = isolateGitConfig();
	});
	afterAll(() => {
		restoreGit();
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	// The walk [actionlint, shellcheck] on committed files; the root is empty after it. prototools has no shellcheck pin if not needed.
	function lint(
		files: Record<string, string>,
		o: { env?: Record<string, string>; prototools?: string } = {},
	) {
		const { dir, remote } = gitRepo(files);
		dirs.push(dir, remote);
		const { out, leftovers, runs } = walkReal(TOOLS, dir, o);
		expect(leftovers).toStrictEqual([]);
		const tools = toolsOf(out);
		expect(tools.map((t) => t.name)).toStrictEqual(['actionlint', 'shellcheck']);
		return { part: tools[0]?.part, companion: tools[1]?.part, runs };
	}
	// The part was read by the real actionlint of the root pin; findings are rule, path, line.
	function hits(part: ReturnType<typeof lint>['part'], files: number) {
		if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
		const pin = ROOT_PINS.actionlint;
		if (pin === undefined) throw new Error('the root .prototools has no actionlint pin');
		expect([part.version, part.files]).toStrictEqual([pin, files]);
		return part.violations.map(({ rule, path, line }) => ({ rule, path, line }));
	}
	const actionlintRun = (runs: ReturnType<typeof lint>['runs']) =>
		runs.find((r) => r.cmd.endsWith('actionlint') && r.argv[0] === '-format');

	test(
		'expression, error and warning, info is silent; shellcheck without scripts is skipped',
		() => {
			const { part, companion, runs } = lint({ [A]: WORKFLOW });
			expect(hits(part, 1)).toStrictEqual([
				{ rule: 'expression', path: A, line: 6 },
				{ rule: 'SC2045', path: A, line: 8 },
				{ rule: 'SC2128', path: A, line: 9 },
			]);
			expect(companion).toStrictEqual(NO_FILES);
			const r = actionlintRun(runs);
			expect(r?.code).toBe(1);
			expect(r?.argv[2]).toMatch(/^-shellcheck=\/.+shellcheck$/);
			expect(r?.err).toBe('');
		},
		TIMEOUT,
	);

	test(
		'without a pinned shellcheck: only expression',
		() => {
			const { part, runs } = lint(
				{ [A]: WORKFLOW },
				{ prototools: `actionlint = "${ROOT_PINS.actionlint}"\n` },
			);
			expect(hits(part, 1)).toStrictEqual([{ rule: 'expression', path: A, line: 6 }]);
			const r = actionlintRun(runs);
			expect(r?.code).toBe(1);
			expect(r?.argv[2]).toBe('-shellcheck=');
		},
		TIMEOUT,
	);

	test(
		'broken YAML: syntax-check',
		() => {
			const bad = '.github/workflows/bad.yml';
			const { part, runs } = lint({ [bad]: 'jobs:\n  j:\n   x: [' });
			expect(hits(part, 1).map((v) => v.rule)).toStrictEqual(['syntax-check']);
			if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
			expect(part.violations[0]?.message.startsWith('could not parse as YAML')).toBe(true);
			expect(actionlintRun(runs)?.code).toBe(1);
		},
		TIMEOUT,
	);

	test(
		'a path ignore in the repository config applies to its own file',
		() => {
			const config = [
				'paths:',
				`  ${A}:`,
				'    ignore:',
				"      - 'shellcheck reported issue in this script: SC2045:.+'",
				'',
			].join('\n');
			const { part } = lint({
				[A]: WORKFLOW,
				[SPACED]: WORKFLOW,
				'.github/actionlint.yaml': config,
			});
			const rows = hits(part, 2);
			expect(rows.filter((r) => r.path === A).map((r) => r.rule)).toStrictEqual([
				'expression',
				'SC2128',
			]);
			expect(rows.filter((r) => r.path === SPACED).map((r) => r.rule)).toStrictEqual([
				'expression',
				'SC2045',
				'SC2128',
			]);
		},
		TIMEOUT,
	);

	test(
		'a name with a space is one argument, with its own violations',
		() => {
			const { part, runs } = lint({ 'seed.txt': 'seed\n', [SPACED]: WORKFLOW });
			expect(hits(part, 1).map((r) => r.path)).toStrictEqual([SPACED, SPACED, SPACED]);
			expect(actionlintRun(runs)?.argv.at(-1)).toBe(SPACED);
		},
		TIMEOUT,
	);

	test(
		'SHELLCHECK_OPTS of the run does not silence findings: the entry adjustment strips the variable',
		() => {
			// -S error would hide the SC2128 warning if the variable reached the shellcheck inside actionlint.
			const { part } = lint({ [A]: WORKFLOW }, { env: { SHELLCHECK_OPTS: '-S error' } });
			expect(hits(part, 1).map((r) => r.rule)).toStrictEqual(['expression', 'SC2045', 'SC2128']);
		},
		TIMEOUT,
	);
});
