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
	walk,
	walkReal,
} from './testkit-walk.ts';

afterAll(cleanMade);

const TOOLS = [actionlintTool, shellcheckTool];
// Выводы проб, которые разбирают записи: версия 1.2.3, как у пинов `walk`.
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
const scJson = (...lines: number[]): GuardrailRun => ({
	code: lines.length > 0 ? 1 : 0,
	err: '',
	out: JSON.stringify({
		comments: lines.map((line) => ({
			file: 'a.sh',
			line,
			endLine: line,
			column: 1,
			endColumn: 2,
			level: 'warning',
			code: 2086,
			message: `quote at ${line}`,
			fix: null,
		})),
	}),
});

describe('actionlint: запуск через обход, со спутником shellcheck', () => {
	test('журнал — только свои вызовы и спутник; запуска shellcheck нет, его часть skipped', () => {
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

	test('файл из git, которого нет на диске, не уходит; shellcheck без скриптов skipped', () => {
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

	test('спутник недоступен — actionlint с -shellcheck=, часть shellcheck недоступна, пин не читается', () => {
		// Строки поиска и пробы shellcheck в таблице есть (pins), а в .prototools его пина нет: вызов был бы возможен.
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

	test('нет пина actionlint при скриптах и workflow — actionlint недоступен, shellcheck отработал на скриптах', () => {
		const files = { 'a.sh': 'echo\n', 'scripts/b.bash': 'echo\n', [WF]: 'on: push\n' };
		walk(
			{
				files,
				tools: TOOLS,
				pins: ['actionlint', 'shellcheck'],
				prototools: names('shellcheck'),
				probes: PROBES,
				rows: { [scRun(['a.sh', 'scripts/b.bash'])]: scJson() },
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

	test('только скрипт — actionlint skipped, не ищется и не зовётся; shellcheck запущен', () => {
		walk(
			{
				files: { 'a.sh': 'echo $x\n' },
				tools: TOOLS,
				probes: PROBES,
				rows: { [scRun(['a.sh'])]: scJson(3) },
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

	test('два workflow — files 2, находки разобраны', () => {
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

	test('нет .prototools при workflow — недоступны оба, вызов один (git), поиска нет', () => {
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

	test('нет .prototools, только скрипт — shellcheck недоступен, ненужный actionlint skipped, вызов один (git)', () => {
		const dir = repoDir({ 'a.sh': 'echo\n' });
		made.push(dir);
		const fake = fakeGuardrailRunner({
			[GIT]: tracked('a.sh'),
			[FIND_AL]: OK('/bin/actionlint\n'),
			[PROBE_AL]: OK(PROBES.actionlint),
			[FIND_SC]: OK('/bin/shellcheck\n'),
			[PROBE_SC]: OK(PROBES.shellcheck),
			[scRun(['a.sh'])]: scJson(),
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

	test('SHELLCHECK_OPTS прогона не доходит ни до одного запуска, в том числе actionlint', () => {
		walk(
			{
				files: { [WF]: 'on: push\n', 'a.sh': 'echo\n' },
				tools: TOOLS,
				probes: PROBES,
				env: { SHELLCHECK_OPTS: '-x', KEEP: 'kept' },
				rows: { [alRun([WF])]: OK(''), [scRun(['a.sh'])]: scJson() },
			},
			({ calls, tmp, env }) => {
				// В окружении прогона переменная есть, а вызовы порта её не видят.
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

describe('настоящий actionlint', () => {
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

	// Обход [actionlint, shellcheck] на закоммиченных файлах; корень после обхода пуст. prototools — без пина shellcheck, если он не нужен.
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
	// Часть прочитана настоящим actionlint пина корня; находки — правило, путь, строка.
	function hits(part: ReturnType<typeof lint>['part'], files: number) {
		if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
		const pin = ROOT_PINS.actionlint;
		if (pin === undefined) throw new Error('.prototools корня без пина actionlint');
		expect([part.version, part.files]).toStrictEqual([pin, files]);
		return part.violations.map(({ rule, path, line }) => ({ rule, path, line }));
	}
	const actionlintRun = (runs: ReturnType<typeof lint>['runs']) =>
		runs.find((r) => r.cmd.endsWith('actionlint') && r.argv[0] === '-format');

	test(
		'expression, error и warning, info молчит; shellcheck без скриптов — skipped',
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
		'без пиненного shellcheck — только expression',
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
		'битый YAML — syntax-check',
		() => {
			const bad = '.github/workflows/bad.yml';
			const { part, runs } = lint({ [bad]: 'jobs:\n  j:\n   x: [' });
			if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
			expect(part.violations.map((v) => v.rule)).toStrictEqual(['syntax-check']);
			expect(part.violations[0]?.message.startsWith('could not parse as YAML')).toBe(true);
			expect(actionlintRun(runs)?.code).toBe(1);
		},
		TIMEOUT,
	);

	test(
		'игнор путей в конфиге репозитория действует для своего файла',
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
		'имя с пробелом — один аргумент, свои нарушения',
		() => {
			const { part, runs } = lint({ 'seed.txt': 'seed\n', [SPACED]: WORKFLOW });
			expect(hits(part, 1).map((r) => r.path)).toStrictEqual([SPACED, SPACED, SPACED]);
			expect(actionlintRun(runs)?.argv.at(-1)).toBe(SPACED);
		},
		TIMEOUT,
	);

	test(
		'SHELLCHECK_OPTS прогона не гасит находки: поправка записи срезает переменную',
		() => {
			// -S error спрятал бы warning SC2128, если бы переменная дошла до shellcheck внутри actionlint.
			const { part } = lint({ [A]: WORKFLOW }, { env: { SHELLCHECK_OPTS: '-S error' } });
			expect(hits(part, 1).map((r) => r.rule)).toStrictEqual(['expression', 'SC2045', 'SC2128']);
		},
		TIMEOUT,
	);
});
