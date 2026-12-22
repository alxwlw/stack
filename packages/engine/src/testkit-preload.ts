// Preload `bun test` (bunfig.toml): один корень временных каталогов на прогон. TMPDIR указывает на него, поэтому всё,
// что тесты кладут в tmpdir(), исчезает вместе с корнем — убирать за собой им не нужно.
// Корень стирает сторож, а не process.on('exit') и не afterAll: `bun test` 'exit' не посылает, а afterAll из preload
// не идёт после падения под --bail и под --rerun-each идёт раньше последней загрузки файла — mkdtemp на верхнем уровне
// модуля падает с ENOENT.
import { spawn } from 'node:child_process';
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PREFIX = 'stack-test-';
// Живой прогон суток не длится: корень старше остался от прогона, у которого убили и сторожа.
const STALE_MS = 24 * 60 * 60 * 1000;

// Прямо в tmpdir(), без общего родителя: на машине с одним /tmp на всех он достался бы первому пользователю.
const parent = tmpdir();
const root = mkdtempSync(join(parent, PREFIX));
process.env.TMPDIR = root;

// Сторож — отдельный sh, который держит stdin-канал процесса и стирает корень на конце файла, когда процесс закончился.
// Сторож в своей группе процессов (detached: новый сеанс без бинарника setsid, которого на macOS нет): раннер, который
// убивает группу после выхода или получает Ctrl-C, его не заденет. stdout он наследует, поэтому читатель канала
// процесса видит конец потока только после уборки.
spawn('sh', ['-c', 'cat >/dev/null; rm -rf "$0"', root], {
	detached: true,
	stdio: ['pipe', 'inherit', 'inherit'],
}).unref();

for (const name of readdirSync(parent)) {
	const path = join(parent, name);
	if (!name.startsWith(PREFIX) || path === root) continue;
	try {
		if (Date.now() - lstatSync(path).mtimeMs > STALE_MS)
			rmSync(path, { recursive: true, force: true });
	} catch {
		// Чужой каталог, каталог без прав или уже убранный соседним прогоном: уборка — не повод ронять тесты.
	}
}
