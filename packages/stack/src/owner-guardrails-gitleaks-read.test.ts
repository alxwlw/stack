import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { gitleaksTool } from '@alxwlw/stack-engine/internal/guardrails-gitleaks.ts';
import {
	git,
	gitRepo,
	isolateGitConfig,
	put,
	repoDir,
} from '@alxwlw/stack-engine/internal/testkit.ts';
import { parts, ROOT_PINS, walkReal } from '@alxwlw/stack-engine/internal/testkit-walk.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { canonFile } from './testkit-owner.ts';

// 64 hex собираются во время выполнения, поэтому eth-правило канона не видит их в исходнике; в имени
// нет слов key, secret, token, которые ищет generic-api-key из правил по умолчанию.
const HEX = '0123456789abcdef'.repeat(4);

const LINE = `ETH_PRIV=0x${HEX}\n`;

const RULE = 'eth-private-key-no-prefix';

// Имя файла игнора gitleaks собрано из частей: в репозитории стека такого файла нет.
const IGNORE_FILE = ['.gitleaks', 'ignore'].join('');

const PIN = ROOT_PINS.gitleaks ?? '';

describe('настоящий gitleaks через обход', () => {
	const TIMEOUT = 30_000;
	let restore = (): void => {};
	const dirs: string[] = [];
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => {
		restore();
		for (const d of dirs) rmSync(d, { recursive: true, force: true });
	});

	const CLEAN_SOURCE = 'export const a = 1;\n';

	// Репозиторий с каноном gitleaks и закоммиченным чистым файлом исходников.
	function fixture(extra: Record<string, string> = {}): string {
		const { dir } = gitRepo({
			'.gitleaks.toml': canonFile('.gitleaks.toml'),
			'.gitleaks.canon.toml': canonFile('.gitleaks.canon.toml'),
			'src/a.ts': CLEAN_SOURCE,
			...extra,
		});
		dirs.push(dir);
		return dir;
	}

	// Обход [gitleaks] без базы PR на настоящем gitleaks пина корня: корень после него пуст; переменные случая — в
	// окружение, которое получает обход (`over`).
	function scan(dir: string, over: Record<string, string> = {}) {
		const { out, leftovers } = walkReal([gitleaksTool], dir, { env: over });
		expect(leftovers).toStrictEqual([]);
		const { tools } = parts(out);
		expect(tools.map((t) => t.name)).toStrictEqual(['gitleaks']);
		const part = tools[0]?.part;
		if (part === undefined) throw new Error('no gitleaks part');
		return { out, part };
	}

	const paths = (part: ReturnType<typeof scan>['part']): string[] => {
		if (!('violations' in part)) throw new Error(JSON.stringify(part));
		return part.violations.map((v) => v.path);
	};

	function commit(dir: string, path: string, content: string): void {
		put(dir, path, content);
		git(dir, 'add', path);
		git(dir, 'commit', '-m', `add ${path}`);
	}

	test(
		'секрет вне отслеживаемых файлов не виден, в закоммиченном — одно нарушение без значения',
		() => {
			const dir = fixture({ '.gitignore': '*.local\n.worktrees/\n' });
			put(dir, '.env', LINE);
			put(dir, 'x.local', LINE);
			git(dir, 'worktree', 'add', '--detach', '.worktrees/wt');
			put(dir, '.worktrees/wt/untracked.ts', LINE);
			put(dir, 'nested/leak.ts', LINE);
			git(join(dir, 'nested'), 'init', '-b', 'main');
			git(join(dir, 'nested'), 'add', 'leak.ts');
			git(join(dir, 'nested'), 'commit', '-m', 'nested');

			const clean = scan(dir).part;
			expect(clean).toStrictEqual({ version: PIN, files: 4, violations: [] });

			commit(dir, 'src/b.ts', LINE);
			const leaked = scan(dir);
			expect(paths(leaked.part)).toStrictEqual(['src/b.ts']);
			expect(leaked.part).toMatchObject({
				violations: [{ tool: 'gitleaks', rule: RULE, line: 1 }],
			});
			expect(JSON.stringify(leaked.out)).not.toContain(HEX);
			expect(JSON.stringify(leaked.out)).not.toContain(HEX.slice(0, 16));
		},
		TIMEOUT,
	);

	test(
		'закоммиченный чистый файл дописан секретом на диске без коммита — находка',
		() => {
			const dir = fixture();
			writeFileSync(join(dir, 'src/a.ts'), `${CLEAN_SOURCE}${LINE}`);
			expect(paths(scan(dir).part)).toStrictEqual(['src/a.ts']);
		},
		TIMEOUT,
	);

	test(
		'GITLEAKS_CONFIG из окружения родителя не подменяет конфиг репозитория',
		() => {
			const dir = fixture();
			commit(dir, 'src/b.ts', LINE);
			const outside = repoDir({ 'empty.toml': 'title = "empty"\n' });
			dirs.push(outside);
			// Пустой конфиг подменил бы конфиг репозитория целиком и спрятал находку: она есть — действует конфиг
			// репозитория, поправка записи переменную срезала.
			const over = { GITLEAKS_CONFIG: join(outside, 'empty.toml') };
			expect(paths(scan(dir, over).part)).toStrictEqual(['src/b.ts']);
		},
		TIMEOUT,
	);

	test(
		'файл игнора и gitleaks:allow гасят находки только закоммиченными',
		() => {
			const dir = fixture();
			commit(dir, 'src/b.ts', LINE);
			commit(dir, 'src/c.ts', `ETH_PRIV=0x${HEX} # gitleaks:allow\n`);
			put(dir, IGNORE_FILE, `src/b.ts:${RULE}:1\n`);
			// Файл игнора не отслеживается — в копию не попадает, находка остаётся; второй файл погашен allow.
			expect(paths(scan(dir).part)).toStrictEqual(['src/b.ts']);
			git(dir, 'add', IGNORE_FILE);
			git(dir, 'commit', '-m', 'ignore');
			expect(scan(dir).part).toStrictEqual({ version: PIN, files: 6, violations: [] });
		},
		TIMEOUT,
	);
});
