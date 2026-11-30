import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import { guardrailsNotes } from './guardrails-rule.ts';
import type { GuardrailRun } from './guardrails-tool.ts';
import {
	PATHSPEC_VERSION,
	PYYAML_VERSION,
	YAMLLINT_VERSION,
	yamllintArgv,
	yamllintTool,
} from './guardrails-yamllint.ts';
import { cleanMade, keyOf, OK, parts, rowKey, walk } from './testkit-walk.ts';

afterAll(cleanMade);

const GIT = 'git ls-files -z';
const FIND = rowKey('proto', ['bin', 'uv']);
const PROBE = rowKey('/bin/uv', yamllintTool.binary.versionArgv);
const RUN = rowKey('/bin/uv', yamllintArgv('.yamllint'));
const NO_FILES = { skipped: 'no files' } as const;
const NO_CONFIG = 'no yamllint config among tracked files (.yamllint)';
const CANON_CONFIGS = ['.yamllint', '.yamllint-canon-ignores', '.yamllint-ignores'];
const tracked = (...paths: string[]): GuardrailRun => OK(paths.map((p) => `${p}\0`).join(''));
const sources = (paths: string[]): Record<string, string> =>
	Object.fromEntries(paths.map((p) => [p, 'x: 1\n']));
// Сбой mkdtemp под /nonexistent: суффикс каталога случайный, остальное — текст целиком.
const copyFailure = {
	unavailable: expect.stringMatching(
		/^copy: ENOENT: no such file or directory, mkdtemp '\/nonexistent\/stack-gitleaks-[A-Za-z0-9]{6}'$/,
	),
};
const toolsOf = (out: Parameters<typeof parts>[0]) => parts(out).tools;

describe('yamllint: запуск через обход', () => {
	// Баннер uv, не равный YAMLLINT_VERSION: версия пометки не может прийти из пробы.
	const probes = { uv: 'uv 1.2.3 (x86_64-unknown-linux-gnu)\n' };

	test('журнал — только свои вызовы', () => {
		let cwd: string | undefined;
		walk(
			{
				files: sources([...CANON_CONFIGS, 'a.yml', 'docs/b.yaml', 'c.txt']),
				tools: [yamllintTool],
				probes,
				rows: {
					[RUN]: (c) => {
						cwd = c;
						return OK('');
					},
				},
			},
			({ calls, tmp, dir }) => {
				expect(calls.map(keyOf)).toStrictEqual([
					'git ls-files -z',
					'proto bin uv',
					'/bin/uv --version',
					`/bin/uv tool run -q --from yamllint==${YAMLLINT_VERSION} --with pyyaml==${PYYAML_VERSION} --with pathspec==${PATHSPEC_VERSION} yamllint -f parsable -c .yamllint .`,
				]);
				expect(cwd?.startsWith(join(tmp, 'stack-gitleaks-'))).toBe(true);
				expect(cwd).not.toBe(dir);
			},
		);
	});

	test('YAML и канонные конфиги отслеживаются — набор из двух YAML, копия по отслеживаемым, пометка, копия убрана', () => {
		const TRACKED = [...CANON_CONFIGS, 'a.yml', 'docs/b.yaml', 'c.txt'];
		let list: string[] = [];
		walk(
			{
				files: { ...sources(TRACKED), 'local.yml': 'x: 1\n' },
				tools: [yamllintTool],
				probes,
				rows: {
					[GIT]: tracked(...TRACKED),
					[RUN]: (cwd) => {
						list = readdirSync(cwd ?? '/nonexistent').sort();
						return OK('');
					},
				},
			},
			({ out, tmp }) => {
				// В наборе два YAML-файла; конфиги без суффикса .yaml/.yml и прочие файлы в набор не входят.
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'yamllint', part: { version: YAMLLINT_VERSION, files: 2, violations: [] } },
				]);
				expect(list).toStrictEqual([...CANON_CONFIGS, 'a.yml', 'c.txt', 'docs'].sort());
				expect(readdirSync(tmp)).toStrictEqual([]);
				expect(guardrailsNotes(out)).toStrictEqual([
					`guardrails yamllint ${YAMLLINT_VERSION}: 2 file(s), 0 finding(s)`,
				]);
			},
		);
	});

	test('версия в пометке — YAMLLINT_VERSION, не версия uv', () => {
		walk(
			{
				files: sources(['.yamllint', 'a.yml']),
				tools: [yamllintTool],
				probes,
				rows: { [RUN]: OK('') },
			},
			({ out }) => {
				expect(YAMLLINT_VERSION).not.toBe('1.2.3');
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'yamllint', part: { version: YAMLLINT_VERSION, files: 1, violations: [] } },
				]);
			},
		);
	});

	test('находки uv разбираются в violations', () => {
		walk(
			{
				files: sources([...CANON_CONFIGS, 'dup.yml']),
				tools: [yamllintTool],
				probes,
				rows: {
					[RUN]: {
						code: 1,
						out: './dup.yml:2:1: [error] duplication of key "a" in mapping (key-duplicates)\n',
						err: '',
					},
				},
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{
						name: 'yamllint',
						part: {
							version: YAMLLINT_VERSION,
							files: 1,
							violations: [
								{
									tool: 'yamllint',
									rule: 'key-duplicates',
									path: 'dup.yml',
									line: 2,
									message: 'duplication of key "a" in mapping',
								},
							],
						},
					},
				]);
			},
		);
	});

	test('YAML нет — часть skipped, ни proto bin uv, ни вызова uv', () => {
		walk(
			{ files: sources(['main.ts', '.yamllint']), tools: [yamllintTool], probes },
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([{ name: 'yamllint', part: NO_FILES }]);
				expect(calls.map(keyOf)).toStrictEqual([GIT]);
			},
		);
	});

	test('отслеживаемого конфига нет, неотслеживаемый .yamllint в корне — недоступность, uv не зовётся', () => {
		walk(
			{
				files: sources(['a.yml', '.yamllint']),
				tools: [yamllintTool],
				probes,
				rows: { [GIT]: tracked('a.yml') },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'yamllint', part: { unavailable: NO_CONFIG } },
				]);
				expect(calls.map(keyOf)).toStrictEqual([GIT]);
			},
		);
	});

	test('.prototools без пина uv — недоступность, поиска и запуска uv нет', () => {
		walk(
			{ files: sources(['.yamllint', 'a.yml']), tools: [yamllintTool], pins: [] },
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'yamllint', part: { unavailable: '.prototools has no uv pin' } },
				]);
				expect(calls.map(keyOf)).toStrictEqual([GIT]);
			},
		);
	});

	test('копию создаёт одна запись yamllint: cwd под корнем, часть прочитана, копия удалена', () => {
		let cwd: string | undefined;
		walk(
			{
				files: sources(['.yamllint', 'a.yml']),
				tools: [yamllintTool],
				probes,
				rows: {
					[RUN]: (c) => {
						cwd = c;
						return OK('');
					},
				},
			},
			({ out, tmp }) => {
				expect(cwd?.startsWith(join(tmp, 'stack-gitleaks-'))).toBe(true);
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'yamllint', part: { version: YAMLLINT_VERSION, files: 1, violations: [] } },
				]);
				expect(readdirSync(tmp)).toStrictEqual([]);
			},
		);
	});

	test('сбой uv — недоступность со строкой stderr', () => {
		walk(
			{
				files: sources(['.yamllint', 'a.yml']),
				tools: [yamllintTool],
				probes,
				rows: {
					[RUN]: {
						code: 1,
						out: '',
						err: 'error: No solution found when resolving tool dependencies:\n  x\n',
					},
				},
			},
			({ out }) => {
				expect(toolsOf(out)).toStrictEqual([
					{
						name: 'yamllint',
						part: { unavailable: 'error: No solution found when resolving tool dependencies:' },
					},
				]);
			},
		);
	});

	test('uv другой версии — недоступность, запуска нет', () => {
		walk(
			{
				files: sources(['.yamllint', 'a.yml']),
				tools: [yamllintTool],
				env: { UV_BIN: '/x/uv' },
				rows: { '/x/uv --version': OK('uv 0.0.1 (x)\n') },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([
					{
						name: 'yamllint',
						part: { unavailable: 'uv 0.0.1 at /x/uv, .prototools pins 1.2.3 (from UV_BIN)' },
					},
				]);
				expect(calls.map(keyOf)).toStrictEqual([GIT, '/x/uv --version']);
			},
		);
	});

	test('причина yamllint с путём копии — путь репозитория', () => {
		walk(
			{
				files: sources(['.yamllint', 'a.yml']),
				tools: [yamllintTool],
				probes,
				rows: {
					[RUN]: (cwd) => ({
						code: 2,
						out: '',
						err: `Traceback\nFileNotFoundError: [Errno 2] No such file or directory: '${cwd}/.yamllint-ignores'\n`,
					}),
				},
			},
			({ out, tmp }) => {
				const part = toolsOf(out)[0]?.part;
				expect(part).toStrictEqual({
					unavailable:
						"FileNotFoundError: [Errno 2] No such file or directory: '.yamllint-ignores'",
				});
				expect(JSON.stringify(part)).not.toContain(tmp);
			},
		);
	});

	test('сбой копии — часть copy:, uv не запущен', () => {
		walk(
			{
				files: sources(['.yamllint', 'a.yml']),
				tools: [yamllintTool],
				probes,
				env: { TMPDIR: '/nonexistent' },
			},
			({ out, calls }) => {
				expect(toolsOf(out)).toStrictEqual([{ name: 'yamllint', part: copyFailure }]);
				expect(calls.map(keyOf)).toStrictEqual([GIT, FIND, PROBE]);
			},
		);
	});

	test('поправка окружения: YAMLLINT_CONFIG_FILE прогона не доходит до запусков, остальное цело', () => {
		walk(
			{
				files: sources(['.yamllint', 'a.yml']),
				tools: [yamllintTool],
				probes,
				env: { YAMLLINT_CONFIG_FILE: '/elsewhere/yamllint.yml', KEEP: 'kept' },
				rows: { [RUN]: OK('') },
			},
			({ out, calls, tmp }) => {
				expect(calls.map(keyOf)).toStrictEqual([GIT, FIND, PROBE, RUN]);
				expect(calls.map((c) => c.env)).toStrictEqual([
					{ TMPDIR: tmp, KEEP: 'kept' },
					{ TMPDIR: tmp, KEEP: 'kept' },
					{ TMPDIR: tmp, KEEP: 'kept' },
					{ TMPDIR: tmp, KEEP: 'kept' },
				]);
				expect(toolsOf(out)).toStrictEqual([
					{ name: 'yamllint', part: { version: YAMLLINT_VERSION, files: 1, violations: [] } },
				]);
			},
		);
	});
});
