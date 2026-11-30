import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { parsePins } from '../../engine/src/canon.ts';
import { spawnRunner } from '../../engine/src/guardrails-port.ts';
import type { PrBase } from '../../engine/src/pr-base.ts';
import {
	git,
	gitRepo,
	isolateGitConfig,
	protoBin,
	put,
	repoDir,
	ROOT,
	testEnv,
} from '../../engine/src/testkit.ts';
import { readGuardrails } from '../../engine/src/testkit-guardrails-legacy.ts';
import { canonFile } from './testkit-owner.ts';

// 64 hex собираются во время выполнения, поэтому eth-правило канона не видит их в исходнике; в имени
// нет слов key, secret, token, которые ищет generic-api-key из правил по умолчанию.
const HEX = '0123456789abcdef'.repeat(4);

const LINE = `ETH_PRIV=0x${HEX}\n`;

const RULE = 'eth-private-key-no-prefix';

const DESCRIPTION = 'Ethereum private key (32 bytes hex, with or without 0x prefix)';

const ROOT_PINS = parsePins(readFileSync(join(ROOT, '.prototools'), 'utf8'));

const PIN = ROOT_PINS.gitleaks ?? '';

const MAIN: PrBase = { base: 'origin/main' };

const NO_BASE: PrBase = { skipped: 'no --base outside GitHub Actions' };

describe('настоящий gitleaks: коммиты PR', () => {
	const TIMEOUT = 30_000;
	let bin = '';
	let restore = (): void => {};
	const dirs: string[] = [];
	beforeAll(() => {
		bin = protoBin('gitleaks');
		restore = isolateGitConfig();
	});
	afterAll(() => {
		restore();
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	const prototools = readFileSync(join(ROOT, '.prototools'), 'utf8');

	// main с каноном gitleaks; ветка feature: A добавляет файл с секретом, B удаляет, C меняет README.md.
	function feature(): { dir: string; a: string } {
		const { dir } = gitRepo({
			'.gitleaks.toml': canonFile('.gitleaks.toml'),
			'.gitleaks.canon.toml': canonFile('.gitleaks.canon.toml'),
			'README.md': 'x\n',
		});
		dirs.push(dir);
		git(dir, 'checkout', '-b', 'feature');
		put(dir, 'leak.ts', LINE);
		git(dir, 'add', 'leak.ts');
		git(dir, 'commit', '-m', 'A');
		const a = git(dir, 'rev-parse', 'HEAD').trim();
		git(dir, 'rm', 'leak.ts');
		git(dir, 'commit', '-m', 'B');
		put(dir, 'README.md', 'y\n');
		git(dir, 'add', 'README.md');
		git(dir, 'commit', '-m', 'C');
		return { dir, a };
	}

	function scan(dir: string, pr: PrBase, over: Record<string, string> = {}) {
		const env = testEnv({ GITLEAKS_BIN: bin, ...over });
		const out = readGuardrails(dir, prototools, { run: spawnRunner(dir), env }, pr);
		if ('unavailable' in out) throw new Error(out.unavailable);
		return out;
	}

	test(
		'--base: секрет добавлен в A и удалён в B — одно нарушение с коммитом A, файлы чисты, значения нет',
		() => {
			const { dir, a } = feature();
			const out = scan(dir, { base: 'main' });
			expect(out.commits).toStrictEqual({
				range: `${git(dir, 'rev-parse', 'main').trim().slice(0, 12)}..HEAD`,
				violations: [
					{
						tool: 'gitleaks',
						rule: RULE,
						path: 'leak.ts',
						line: 1,
						message: `${DESCRIPTION} (commit ${a.slice(0, 12)})`,
					},
				],
			});
			expect(out.tools.gitleaks).toStrictEqual({ version: PIN, files: 3, violations: [] });
			expect(JSON.stringify(out)).not.toContain(HEX);
			expect(JSON.stringify(out)).not.toContain(HEX.slice(0, 16));
		},
		TIMEOUT,
	);

	test(
		'база { base: origin/main } — то же нарушение; { base: origin/gone } — недоступно',
		() => {
			const { dir, a } = feature();
			const found = scan(dir, MAIN);
			expect(
				'violations' in found.commits && found.commits.violations.map((v) => v.message),
			).toStrictEqual([`${DESCRIPTION} (commit ${a.slice(0, 12)})`]);
			const gone = scan(dir, { base: 'origin/gone' });
			expect('unavailable' in gone.commits && gone.commits.unavailable).toStartWith(
				'git merge-base origin/gone HEAD: ',
			);
		},
		TIMEOUT,
	);

	test(
		'база { skipped } — пропуск с той же причиной, NO_BASE — пропуск «no --base outside GitHub Actions»',
		() => {
			const { dir } = feature();
			expect(scan(dir, { skipped: 'not a pull request' }).commits).toStrictEqual({
				skipped: 'not a pull request',
			});
			expect(scan(dir, NO_BASE).commits).toStrictEqual({
				skipped: 'no --base outside GitHub Actions',
			});
		},
		TIMEOUT,
	);

	test(
		'GIT_TRACE=1: трассировка git в stderr — commits недоступны с ERR, не ноль нарушений',
		() => {
			const { dir } = feature();
			// Переменная должна дойти до дочернего процесса: окружение из параметра чистит spawnRunner.
			const out = scan(dir, { base: 'main' }, { GIT_TRACE: '1' });
			expect('unavailable' in out.commits && out.commits.unavailable).toStartWith('ERR ');
		},
		TIMEOUT,
	);

	test.each([
		['color.ui = always', '[color]\n\tui = always\n'],
		['color.diff = always', '[color]\n\tdiff = always\n'],
		['format.pretty = oneline', '[format]\n\tpretty = oneline\n'],
		['format.pretty = raw', '[format]\n\tpretty = raw\n'],
		['log.date = relative', '[log]\n\tdate = relative\n'],
		['log.abbrevCommit = true', '[log]\n\tabbrevCommit = true\n'],
	])(
		'конфиг git пользователя с %s не прячет находку и не теряет Commit: вывод git ломает разбор gitleaks',
		(_name, config) => {
			const { dir, a } = feature();
			const cfgDir = repoDir({ gitconfig: config });
			dirs.push(cfgDir);
			const out = scan(dir, { base: 'main' }, { GIT_CONFIG_GLOBAL: join(cfgDir, 'gitconfig') });
			expect(
				'violations' in out.commits && out.commits.violations.map((v) => v.message),
			).toStrictEqual([`${DESCRIPTION} (commit ${a.slice(0, 12)})`]);
		},
		TIMEOUT,
	);

	test(
		'--base HEAD: пустой диапазон — range без нарушений',
		() => {
			const { dir } = feature();
			const head = git(dir, 'rev-parse', 'HEAD').trim();
			expect(scan(dir, { base: 'HEAD' }).commits).toStrictEqual({
				range: `${head.slice(0, 12)}..HEAD`,
				violations: [],
			});
		},
		TIMEOUT,
	);
});
