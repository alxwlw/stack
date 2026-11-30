import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { spawnRunner } from '../../engine/src/guardrails-port.ts';
import {
	parseYamllint,
	YAMLLINT_VERSION,
	yamllintArgv,
} from '../../engine/src/guardrails-yamllint.ts';
import { protoBin, repoDir, testEnv } from '../../engine/src/testkit.ts';
import { launchEnvironment } from '../../engine/src/testkit-guardrails-legacy.ts';
import { canonFile } from './testkit-owner.ts';

describe('настоящий uv и yamllint', () => {
	const TIMEOUT = 60_000;
	let uv = '';
	const dirs: string[] = [];
	beforeAll(() => {
		uv = protoBin('uv');
	});
	afterAll(() => {
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	const fixture = (over: Record<string, string> = {}): string => {
		const dir = repoDir({
			'.yamllint': canonFile('.yamllint'),
			'.yamllint-canon-ignores': canonFile('.yamllint-canon-ignores'),
			'.yamllint-ignores': `${canonFile('.yamllint-ignores')}ignored/\n`,
			'dup.yml': 'a: 1\na: 2\n',
			'truthy.yaml': 'a: yes\n',
			'ignored/x.yml': 'a: 1\na: 2\n',
			'notyaml.txt': 'a: 1\na: 2\n',
			...over,
		});
		dirs.push(dir);
		return dir;
	};

	test(
		'две находки: key-duplicates и truthy; игнор и не-YAML не попадают',
		() => {
			const dir = fixture();
			const parsed = parseYamllint(
				spawnRunner(dir)(uv, yamllintArgv('.yamllint'), dir, launchEnvironment(testEnv())),
			);
			if (!Array.isArray(parsed)) throw new Error(JSON.stringify(parsed));
			expect(parsed.map((v) => `${v.rule} ${v.path}:${v.line}`).sort()).toStrictEqual([
				'key-duplicates dup.yml:2',
				'truthy truthy.yaml:1',
			]);
		},
		TIMEOUT,
	);

	test(
		'нет .yamllint-ignores — недоступность FileNotFoundError, а не «чисто»',
		() => {
			const dir = fixture();
			rmSync(join(dir, '.yamllint-ignores'));
			const parsed = parseYamllint(
				spawnRunner(dir)(uv, yamllintArgv('.yamllint'), dir, launchEnvironment(testEnv())),
			);
			expect(parsed).toMatchObject({ unavailable: expect.stringMatching(/^FileNotFoundError/) });
		},
		TIMEOUT,
	);

	test(
		'холодный кэш без сети — недоступность error: No solution found',
		() => {
			const dir = fixture();
			const cache = mkdtempSync(join(tmpdir(), 'stack-uv-cache-'));
			dirs.push(cache);
			const r = spawnRunner(dir)(uv, yamllintArgv('.yamllint'), dir, {
				...launchEnvironment(testEnv()),
				UV_OFFLINE: '1',
				UV_CACHE_DIR: cache,
			});
			expect(parseYamllint(r)).toMatchObject({
				unavailable: expect.stringMatching(/^error: No solution found/),
			});
		},
		TIMEOUT,
	);

	test(
		'yamllint --version печатает версию из константы',
		() => {
			const dir = fixture();
			// argv — из yamllintArgv с хвостом `-f parsable -c <config> .`, заменённым на `--version`.
			const r = spawnRunner(dir)(
				uv,
				[...yamllintArgv('.yamllint').slice(0, -5), '--version'],
				dir,
				launchEnvironment(testEnv()),
			);
			expect(r.out.trim()).toBe(`yamllint ${YAMLLINT_VERSION}`);
		},
		TIMEOUT,
	);
});
