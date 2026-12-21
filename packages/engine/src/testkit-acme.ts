// Канон acme на диске: пакет, в котором живёт свой вход из двух строк. Построен при загрузке модуля.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { type CanonPackage, readCanonPackage } from './canon-package.ts';
import { testEnv } from './testkit.ts';
import { ACME_FILES, ACME_PACKAGE_JSON, ACME_SETTINGS } from './testkit-sources.ts';

const json = (value: unknown): string => `${JSON.stringify(value, null, '\t')}\n`;

export function writeAcmeCanon(root: string): void {
	const put = (path: string, content: string) => {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), content);
	};
	put('package.json', json(ACME_PACKAGE_JSON));
	put('canon/settings.json', json(ACME_SETTINGS));
	put(
		'canon/manifest.json',
		json({ files: ACME_FILES.map(({ content: _content, ...entry }) => entry) }),
	);
	put('canon/catalogs.json', json({ dev: {} }));
	for (const file of ACME_FILES) put(join('canon', file.src), file.content);
	// Вход — как у владельца, но импорт указывает на main.ts по абсолютному пути.
	put(
		'src/cli.ts',
		`#!/usr/bin/env bun\nimport { main } from '${join(import.meta.dir, 'main.ts')}';\nawait main(new URL('..', import.meta.url));\n`,
	);
}

export const ACME_ROOT: string = mkdtempSync(join(tmpdir(), 'acme-canon-'));
writeAcmeCanon(ACME_ROOT);
// Каталог живёт столько же, сколько процесс, который его создал (DP-017).
process.on('exit', () => rmSync(ACME_ROOT, { recursive: true, force: true }));
// `bun test` выходит, не посылая 'exit': каталог убирает сторож — отдельный sh, который держит stdin-канал процесса и
// стирает каталог на конце файла, когда процесс закончился. Сторож в своей группе процессов (detached: новый сеанс
// без бинарника setsid, которого на macOS нет): раннер, который убивает группу после выхода (verify-task) или получает
// Ctrl-C, его не заденет. stdout он наследует, поэтому читатель канала процесса видит конец потока только после уборки.
const watcher = spawn('sh', ['-c', 'cat >/dev/null; rm -rf "$0"', ACME_ROOT], {
	detached: true,
	stdio: ['pipe', 'inherit', 'inherit'],
});
watcher.unref();
export const ACME_CANON: CanonPackage = readCanonPackage(ACME_ROOT);
export const ACME_ENTRY: string = join(ACME_ROOT, 'src', 'cli.ts');

// Запуск входа acme процессом; репозиторий — cwd, без --repo (флаг добавляет вызывающий). env — к окружению теста.
// code — null, если процесс убит сигналом: такой прогон не равен ни одному ожидаемому коду.
export function runAcme(
	args: string[],
	cwd: string,
	env: Record<string, string> = {},
): { code: number | null; out: string; err: string } {
	const r = Bun.spawnSync(['bun', ACME_ENTRY, ...args], { cwd, env: { ...testEnv(), ...env } });
	return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}
