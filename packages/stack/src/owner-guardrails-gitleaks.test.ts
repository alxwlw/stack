import { rmSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import {
	gitleaksDirArgv,
	gitleaksGitArgv,
	parseGitleaks,
} from '../../engine/src/guardrails-gitleaks.ts';
import { copyTracked } from '../../engine/src/guardrails-walk.ts';
import {
	git,
	gitRepo,
	isolateGitConfig,
	protoBin,
	put,
	repoDir,
	runTool,
} from '../../engine/src/testkit.ts';
import { canonFile } from './testkit-owner.ts';

// 64 hex собираются во время выполнения, поэтому eth-правило канона не видит их в исходнике; в имени
// нет слов key, secret, token, которые ищет generic-api-key из правил по умолчанию.
const HEX = '0123456789abcdef'.repeat(4);

const LINE = `ETH_PRIV=0x${HEX}\n`;

describe('настоящий gitleaks', () => {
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

	const canon = (): Record<string, string> => ({
		'.gitleaks.toml': canonFile('.gitleaks.toml'),
		'.gitleaks.canon.toml': canonFile('.gitleaks.canon.toml'),
	});
	const tracked = ['src/a.ts', 'dir/b c.ts', 'файл.ts', '-x.ts'];

	function scanDir(config?: string) {
		const files: Record<string, string> = { ...canon(), 'untracked.ts': LINE };
		if (config !== undefined) files['.gitleaks.toml'] = config;
		for (const t of tracked) files[t] = LINE;
		const src = repoDir(files);
		dirs.push(src);
		const copy = copyTracked(
			src,
			['.gitleaks.toml', '.gitleaks.canon.toml', ...tracked],
			process.env,
		);
		if ('unavailable' in copy) throw new Error(copy.unavailable);
		dirs.push(copy.dir);
		const run = runTool(bin, gitleaksDirArgv(), copy.dir);
		return {
			run,
			parsed: parseGitleaks({ code: run.status ?? -1, out: run.stdout, err: run.stderr }),
		};
	}

	test('dir по копии: только отслеживаемые, правило канона, секрета нет в выводе', () => {
		const { run, parsed } = scanDir();
		if ('unavailable' in parsed) throw new Error(`${parsed.unavailable}\n${run.ctx}`);
		expect(parsed.map((l) => l.path).sort()).toStrictEqual([
			'-x.ts',
			'dir/b c.ts',
			'src/a.ts',
			'файл.ts',
		]);
		expect(new Set(parsed.map((l) => l.rule))).toStrictEqual(
			new Set(['eth-private-key-no-prefix']),
		);
		for (const s of [HEX, HEX.slice(0, 16)]) {
			expect(run.stdout).not.toContain(s);
			expect(run.stderr).not.toContain(s);
		}
	}, 30_000);

	test('сломанный конфиг — недоступность FTL', () => {
		const { parsed } = scanDir('[extend\npath = ".gitleaks.canon.toml"\n');
		expect('unavailable' in parsed && parsed.unavailable).toStartWith(
			'FTL unable to load gitleaks config',
		);
	}, 30_000);

	test('git по диапазону: находка в удалённом файле, пустой и плохой диапазон', () => {
		const { dir } = gitRepo({ ...canon(), 'README.md': 'x\n' });
		dirs.push(dir);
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
		const head = git(dir, 'rev-parse', 'HEAD').trim();
		const copy = copyTracked(
			dir,
			['.gitleaks.toml', '.gitleaks.canon.toml', 'README.md'],
			process.env,
		);
		if ('unavailable' in copy) throw new Error(copy.unavailable);
		dirs.push(copy.dir);
		const scan = (range: string) => {
			const run = runTool(bin, gitleaksGitArgv(dir, range, true), copy.dir);
			return parseGitleaks({ code: run.status ?? -1, out: run.stdout, err: run.stderr });
		};
		const found = scan(`${base}..HEAD`);
		if ('unavailable' in found) throw new Error(found.unavailable);
		expect(found.map((l) => [l.path, l.commit])).toStrictEqual([['leak.ts', a]]);
		expect(scan(`${head}..HEAD`)).toStrictEqual([]);
		const bad = scan('origin/nope..HEAD');
		expect('unavailable' in bad && bad.unavailable).toStartWith(
			'ERR [git] fatal: ambiguous argument',
		);
	}, 30_000);
});
