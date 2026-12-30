import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { shellcheckTool } from './guardrails-shellcheck.ts';
import { bareVersion, type GuardrailToolModule } from './guardrails-tool.ts';
import { gitRepo, isolateGitConfig, protoBin } from './testkit.ts';
import { cleanMade, fakeTool, keyOf, OK, parts, walk, walkReal } from './testkit-walk.ts';

afterAll(cleanMade);

describe('walk', () => {
	test('a pin is probed with the versionArgv of its entry, the output goes into probes by pin name', () => {
		walk(
			{
				files: { 'a.alpha': 'x' },
				tools: [
					fakeTool('alpha', {
						binary: { proto: 'alpha', versionArgv: ['-V', 'short'], version: bareVersion },
					}),
				],
				prototools: 'alpha = "4.5.6"',
				probes: { alpha: '4.5.6\n' },
				rows: { '/bin/alpha a.alpha': OK() },
			},
			({ out, calls }) => {
				expect(calls.map(keyOf)).toStrictEqual([
					'git ls-files -z',
					'proto bin alpha',
					'/bin/alpha -V short',
					'/bin/alpha a.alpha',
				]);
				expect(parts(out).tools).toStrictEqual([
					{ name: 'alpha', part: { version: '4.5.6', files: 1, violations: [] } },
				]);
			},
		);
	});
});

describe('walkReal', () => {
	const dirs: string[] = [];
	let restoreGit = (): void => {};
	beforeAll(() => {
		restoreGit = isolateGitConfig();
	});
	afterAll(() => {
		restoreGit();
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	// A `/bin/sh` runner in the copy: it prints the launch directory and the run environment variables and leaves a file
	// in the temporary directory root; the step returns the PR base the walk called it with.
	let printed: string[] = [];
	const SCRIPT =
		'printf "%s\\n" "$(pwd -P)" "$(cd "$TMPDIR" && pwd -P)" "$TMPDIR" "$MARK" "$SHELLCHECK_BIN" "$GIT_CONFIG_GLOBAL"; : > "$TMPDIR/left"; echo note >&2; exit 3';
	const shTool: GuardrailToolModule<string> = {
		name: 'sh',
		files: ({ files }) => files.filter((f) => f.endsWith('.probe')),
		binary: { command: () => '/bin/sh' },
		place: 'copy',
		argv: () => ['-c', SCRIPT],
		parse: (run) => {
			printed = run.out.split('\n');
			return { version: '0.0.0', violations: [] };
		},
		follow: { label: 'base', run: ({ prBase }) => ({ skipped: JSON.stringify(prBase) }) },
	};
	// A proto entry without files of its own: its path is in the environment, it is neither looked for nor run.
	const idle: GuardrailToolModule<string> = { ...shellcheckTool, files: () => [] };

	test('the environment is testEnv, TMPDIR of the private root, <NAME>_BIN of the root pin and o.env on top; leftovers is the root', () => {
		const { dir, remote } = gitRepo({ 'a.probe': 'x\n' });
		dirs.push(dir, remote);
		const { out, leftovers, runs } = walkReal([shTool, idle], dir, { env: { MARK: 'mark-1' } });
		expect(runs).toStrictEqual([
			{ cmd: 'git', argv: ['ls-files', '-z'], code: 0, out: 'a.probe\0', err: '' },
			{ cmd: '/bin/sh', argv: ['-c', SCRIPT], code: 3, out: printed.join('\n'), err: 'note\n' },
		]);
		const [cwd, realTmp, tmp, mark, bin, gitConfig] = printed;
		expect(cwd?.startsWith(`${realTmp}/stack-gitleaks-`)).toBe(true);
		expect(tmp?.startsWith(join(tmpdir(), 'stack-private-tmp-'))).toBe(true);
		expect([mark, bin, gitConfig]).toStrictEqual([
			'mark-1',
			protoBin('shellcheck'),
			process.env.GIT_CONFIG_GLOBAL,
		]);
		expect(leftovers).toStrictEqual(['left']);
		expect(parts(out)).toStrictEqual({
			tools: [
				{ name: 'sh', part: { version: '0.0.0', files: 1, violations: [] } },
				{ name: 'shellcheck', part: { skipped: 'no files' } },
			],
			steps: [
				{
					label: 'base',
					part: { skipped: JSON.stringify({ skipped: 'no --base outside GitHub Actions' }) },
				},
			],
		});
	}, 30_000);

	test('o.prototools replaces the root pins', () => {
		const { dir, remote } = gitRepo({ 'c.sh': '#!/bin/sh\necho c\n' });
		dirs.push(dir, remote);
		const { out, runs } = walkReal([shellcheckTool], dir, { prototools: 'hadolint = "9.9.9"\n' });
		expect(parts(out).tools).toStrictEqual([
			{ name: 'shellcheck', part: { unavailable: '.prototools has no shellcheck pin' } },
		]);
		expect(runs.map((r) => r.cmd)).toStrictEqual(['git']);
	}, 30_000);

	test('o.prBase reaches the step', () => {
		const { dir, remote } = gitRepo({ 'b.probe': 'y\n' });
		dirs.push(dir, remote);
		const { out } = walkReal([shTool], dir, { prBase: { base: 'origin/dev' } });
		expect(parts(out).steps).toStrictEqual([
			{ label: 'base', part: { skipped: JSON.stringify({ base: 'origin/dev' }) } },
		]);
	}, 30_000);
});
