import { rmSync } from 'node:fs';

import { gitleaksTool } from '@alxwlw/stack-engine/internal/guardrails-gitleaks.ts';
import { spawnRunner } from '@alxwlw/stack-engine/internal/guardrails-port.ts';
import { launchEnvironment } from '@alxwlw/stack-engine/internal/guardrails-walk.ts';
import {
	git,
	gitRepo,
	isolateGitConfig,
	protoBin,
	put,
	testEnv,
} from '@alxwlw/stack-engine/internal/testkit.ts';
import { parts, ROOT_PINS, walkReal } from '@alxwlw/stack-engine/internal/testkit-walk.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { canonFile } from './testkit-owner.ts';

// 64 hex собираются во время выполнения, поэтому eth-правило канона не видит их в исходнике; в имени
// нет слов key, secret, token, которые ищет generic-api-key из правил по умолчанию.
const HEX = '0123456789abcdef'.repeat(4);

const LINE = `ETH_PRIV=0x${HEX}\n`;

const PIN = ROOT_PINS.gitleaks ?? '';

const RULE = 'eth-private-key-no-prefix';

const DESCRIPTION = 'Ethereum private key (32 bytes hex, with or without 0x prefix)';

describe('настоящий gitleaks', () => {
	const dirs: string[] = [];
	let restore = (): void => {};
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => {
		restore();
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	const canon = (): Record<string, string> => ({
		'.gitleaks.toml': canonFile('.gitleaks.toml'),
		'.gitleaks.canon.toml': canonFile('.gitleaks.canon.toml'),
	});
	const tracked = ['src/a.ts', 'dir/b c.ts', 'файл.ts', '-x.ts'];

	// Обход [gitleaks] на закоммиченных файлах: копию, cwd и argv собирает обход; корень после него пуст.
	// Неотслеживаемый файл с секретом лежит в рабочем каталоге, но в копию не попадает.
	function scanDir(config?: string) {
		const files: Record<string, string> = { ...canon() };
		if (config !== undefined) files['.gitleaks.toml'] = config;
		for (const t of tracked) files[t] = LINE;
		const { dir, remote } = gitRepo(files);
		dirs.push(dir, remote);
		put(dir, 'untracked.ts', LINE);
		const { out, leftovers, runs } = walkReal([gitleaksTool], dir);
		expect(leftovers).toStrictEqual([]);
		const found = parts(out).tools;
		expect(found.map((t) => t.name)).toStrictEqual(['gitleaks']);
		return { part: found[0]?.part, runs };
	}

	test('dir по копии: только отслеживаемые, правило канона, секрета нет в выводе', () => {
		const { part, runs } = scanDir();
		if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
		// Часть прочитана настоящим gitleaks пина корня по всему набору: два конфига канона и четыре файла.
		expect([part.version, part.files]).toStrictEqual([PIN, 2 + tracked.length]);
		expect(part.violations.map((l) => l.path).sort()).toStrictEqual([
			'-x.ts',
			'dir/b c.ts',
			'src/a.ts',
			'файл.ts',
		]);
		expect(new Set(part.violations.map((l) => l.rule))).toStrictEqual(new Set([RULE]));
		const scan = runs.filter((r) => r.argv[0] === 'dir');
		expect(scan.map((r) => r.code)).toStrictEqual([3]);
		for (const r of scan) {
			for (const s of [HEX, HEX.slice(0, 16)]) {
				expect(r.out).not.toContain(s);
				expect(r.err).not.toContain(s);
			}
		}
	}, 30_000);

	test('сломанный конфиг — недоступность FTL', () => {
		const { part, runs } = scanDir('[extend\npath = ".gitleaks.canon.toml"\n');
		expect('unavailable' in (part ?? {}) && part).toStrictEqual({
			unavailable: expect.stringMatching(/^FTL unable to load gitleaks config/),
		});
		expect(runs.filter((r) => r.argv[0] === 'dir').map((r) => r.code)).toStrictEqual([1]);
	}, 30_000);

	// main с каноном gitleaks; ветка feature: A добавляет файл с секретом, B удаляет его, C меняет README.md.
	function history(): { dir: string; base: string; a: string; head: string } {
		const { dir, remote } = gitRepo({ ...canon(), 'README.md': 'x\n' });
		dirs.push(dir, remote);
		const base = git(dir, 'rev-parse', 'main').trim();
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
		return { dir, base, a, head: git(dir, 'rev-parse', 'HEAD').trim() };
	}

	// Обход с базой: шаг коммитов и запуск `gitleaks git` порта (код и отчёт как их напечатал процесс).
	function scanRange(dir: string, base: string) {
		const { out, leftovers, runs } = walkReal([gitleaksTool], dir, { prBase: { base } });
		expect(leftovers).toStrictEqual([]);
		const step = parts(out).steps[0];
		expect(step?.label).toBe('gitleaks commits');
		const gitRun = runs.filter((r) => r.argv[0] === 'git' && r.cmd !== 'git');
		expect(gitRun).toHaveLength(1);
		return { part: step?.part, run: gitRun[0] };
	}

	test('git по диапазону: находка в удалённом файле — одно нарушение с коммитом A', () => {
		const { dir, base, a } = history();
		const { part, run } = scanRange(dir, base);
		expect(part).toStrictEqual({
			heading: `${base.slice(0, 12)}..HEAD`,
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
		// Полный коммит и код выхода — как напечатал процесс: сообщение нарушения несёт только 12 знаков.
		expect(run?.code).toBe(3);
		const report = JSON.parse(run?.out ?? '[]') as { File: string; Commit: string }[];
		expect(report.map((l) => [l.File, l.Commit])).toStrictEqual([['leak.ts', a]]);
	}, 30_000);

	test('git по диапазону: пустой диапазон — heading без нарушений', () => {
		const { dir, head } = history();
		const { part, run } = scanRange(dir, 'HEAD');
		expect(part).toStrictEqual({ heading: `${head.slice(0, 12)}..HEAD`, violations: [] });
		expect(run?.code).toBe(0);
		expect(JSON.parse(run?.out ?? 'x')).toStrictEqual([]);
	}, 30_000);

	test('git по плохому диапазону — недоступность ERR [git]', () => {
		// Названное исключение: плохой диапазон обход не строит (merge-base вернул бы настоящий коммит),
		// поэтому merge-base подставлен, а запуск gitleaks — настоящий.
		const { dir } = history();
		const spawn = spawnRunner(dir);
		const env = launchEnvironment([gitleaksTool], testEnv());
		const gone = 'f'.repeat(40);
		const result = gitleaksTool.follow.run({
			root: dir,
			files: ['.gitleaks.toml', '.gitleaks.canon.toml', 'README.md'],
			prBase: { base: 'origin/nope' },
			bin: protoBin('gitleaks'),
			launch: (cmd, argv) => spawn(cmd, argv, dir, env),
			launchAtRoot: () => ({ code: 0, out: `${gone}\n`, err: '' }),
		});
		expect(result).toStrictEqual({
			unavailable: `ERR [git] fatal: Invalid revision range ${gone}..HEAD`,
		});
	}, 30_000);
});
