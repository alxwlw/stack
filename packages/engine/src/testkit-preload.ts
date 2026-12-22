// Preload `bun test` (bunfig.toml): один корень временных каталогов на прогон. TMPDIR указывает на него, поэтому всё,
// что тесты кладут в tmpdir(), исчезает вместе с корнем — убирать за собой им не нужно.
// Корень стирает сторож, а не process.on('exit') и не afterAll: `bun test` 'exit' не посылает, а afterAll из preload
// не идёт после падения под --bail и под --rerun-each идёт раньше последней загрузки файла — mkdtemp на верхнем уровне
// модуля падает с ENOENT.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PREFIX = 'stack-test-';
// Уборка удаляет только то, что мог создать mkdtemp: префикс и шесть знаков.
const ROOT_NAME = /^stack-test-[A-Za-z0-9]{6}$/;
// Живой прогон суток не длится: корень старше остался от прогона, у которого убили и сторожа.
const STALE_MS = 24 * 60 * 60 * 1000;

// Прямо в tmpdir(), без общего родителя: на машине с одним /tmp на всех он достался бы первому пользователю.
const parent = tmpdir();
const root = mkdtempSync(join(parent, PREFIX));
process.env.TMPDIR = root;

// Сторож — sh, который ждёт конца канала на fd 3 и стирает корень: канал открыт, пока жив процесс.
// Под --isolate и --parallel bun исполняет preload на каждый файл и после файла убивает по pid тех потомков, за
// которыми следит, поэтому внешний sh оставляет ждать фоновую подоболочку и сразу выходит, а preload дожидается этого
// выхода: иначе короткий файл кончается раньше, чем подоболочка запущена, и bun убивает ещё не отцепившийся сторож.
// Канал не на stdin: stdin процесса bun закрывает, когда тот выходит, и корень исчез бы посреди прогона.
// Свой сеанс (detached: без бинарника setsid, которого на macOS нет): раннер, который убивает группу после выхода или
// получает Ctrl-C, сторожа не заденет. stdout он наследует, поэтому читатель канала процесса видит конец потока только
// после уборки (кроме --parallel: там это канал рабочего процесса).
const watcher = spawn('sh', ['-c', '(cat <&3 >/dev/null && rm -rf "$0") &', root], {
	detached: true,
	stdio: ['ignore', 'inherit', 'inherit', 'pipe'],
});
await once(watcher, 'exit');

let names: string[] = [];
try {
	names = readdirSync(parent);
} catch {
	// tmpdir() без права на чтение: убирать нечего, прогону это не мешает.
}
for (const name of names) {
	const path = join(parent, name);
	if (!ROOT_NAME.test(name) || path === root) continue;
	try {
		if (Date.now() - lstatSync(path).mtimeMs > STALE_MS)
			rmSync(path, { recursive: true, force: true });
	} catch {
		// Чужой каталог, каталог без прав или уже убранный соседним прогоном: уборка — не повод ронять тесты.
	}
}
