import { spawn } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { fakeBin, git, ROOT, testEnv } from './testkit.ts';

// Дочерний набор: печатает свой tmpdir() и создаёт каталоги — на верхнем уровне модуля и внутри теста.
// PRELOAD_READY — записать tmpdir() в этот файл и ждать сигнала; PRELOAD_LATE — создать каталог ещё и через секунду
// после начала; PRELOAD_FAIL — упасть.
const PROBE = `import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

console.log('TMP=' + tmpdir());
mkdtempSync(join(tmpdir(), 'probe-load-'));

test('probe', async () => {
	mkdtempSync(join(tmpdir(), 'probe-test-'));
	const ready = process.env.PRELOAD_READY;
	if (ready !== undefined) {
		writeFileSync(ready, tmpdir() + '\\n');
		await Bun.sleep(60_000);
	}
	if (process.env.PRELOAD_LATE !== undefined) {
		// Страховка: начни bun закрывать при сборке мусора канал сторожа, на который никто не ссылается, корень пропал бы
		// здесь. Сегодня (1.5.0) сборка канал не закрывает.
		Bun.gc(true);
		await Bun.sleep(1000);
		mkdtempSync(join(tmpdir(), 'probe-late-'));
	}
	expect(process.env.PRELOAD_FAIL).toBeUndefined();
}, 90_000);
`;

const TIMEOUT = 20_000;
const HOUR = 3_600_000;

// Свой TMPDIR дочернего прогона и файл набора рядом с ним: в TMPDIR не должно лежать ничего, кроме корня прогона.
function sandbox(name = 'tmp'): { base: string; tmp: string; probe: string } {
	const base = mkdtempSync(join(tmpdir(), 'stack-pre-'));
	const tmp = join(base, name);
	mkdirSync(tmp);
	const probe = join(base, 'probe.test.ts');
	writeFileSync(probe, PROBE);
	return { base, tmp, probe };
}

// stdout — канал, который наследует сторож: конец потока наступает после уборки, ждать отдельно не нужно.
function run(
	probes: string | string[],
	tmp: string,
	flags: string[] = [],
	env: Record<string, string> = {},
) {
	const r = Bun.spawnSync(['bun', 'test', ...flags, ...[probes].flat()], {
		cwd: ROOT,
		env: testEnv({ TMPDIR: tmp, ...env }),
	});
	return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

function aged(path: string, hours: number): void {
	const at = new Date(Date.now() - hours * HOUR);
	utimesSync(path, at, at);
}

async function until(done: () => boolean): Promise<void> {
	const deadline = Date.now() + 5000;
	while (!done() && Date.now() < deadline) await Bun.sleep(10);
}

// sh, который начинает не сразу: файл успевает кончиться, и bun убивает ещё не отцепившийся сторож.
const SLOW_SH = fakeBin({ sh: 'sleep 0.3\nexec /bin/sh "$@"' }).env;

type Ending = {
	name: string;
	flags: string[];
	env: Record<string, string>;
	code: number;
	dir: string;
	files: number;
};

test.each<Ending>([
	{ name: 'зелёный', flags: [], env: {}, code: 0, dir: 'tmp', files: 1 },
	{
		name: 'красный под --bail',
		flags: ['--bail'],
		env: { PRELOAD_FAIL: '1' },
		code: 1,
		dir: 'tmp',
		files: 1,
	},
	{ name: '--rerun-each 2', flags: ['--rerun-each', '2'], env: {}, code: 0, dir: 'tmp', files: 1 },
	{ name: 'TMPDIR с пробелом в имени', flags: [], env: {}, code: 0, dir: 't m p', files: 1 },
	// Под этими флагами bun исполняет preload на каждый файл и после файла убивает своих потомков.
	{ name: '--isolate', flags: ['--isolate'], env: {}, code: 0, dir: 'tmp', files: 3 },
	{
		name: '--isolate, sh сторожа стартует медленно',
		flags: ['--isolate'],
		env: SLOW_SH,
		code: 0,
		dir: 'tmp',
		files: 3,
	},
	{ name: '--parallel=2', flags: ['--parallel=2'], env: {}, code: 0, dir: 'tmp', files: 3 },
])(
	'прогон не оставляет каталога: $name',
	async ({ flags, env, code, dir, files }) => {
		const { base, tmp, probe } = sandbox(dir);
		const more = Array.from({ length: files - 1 }, (_, i) => join(base, `probe${i}.test.ts`));
		for (const path of more) writeFileSync(path, PROBE);
		const r = run([probe, ...more], tmp, flags, env);
		expect(r.code, r.err).toBe(code);
		// Под --parallel вывод файлов приходит в stderr.
		const root = /^TMP=(.*)$/m.exec(`${r.out}\n${r.err}`)?.[1] ?? '';
		expect(dirname(root)).toBe(tmp);
		expect(basename(root)).toMatch(/^stack-test-[A-Za-z0-9]{6}$/);
		// Под --parallel сторож держит канал рабочего процесса, а не этот: конец потока уборки не дожидается.
		if (flags.includes('--parallel=2')) await until(() => readdirSync(tmp).length === 0);
		expect(readdirSync(tmp)).toStrictEqual([]);
	},
	TIMEOUT,
);

test(
	'корень на месте, пока прогон идёт',
	() => {
		const { tmp, probe } = sandbox();
		const r = run(probe, tmp, [], { PRELOAD_LATE: '1' });
		expect(r.code, r.err).toBe(0);
		expect(readdirSync(tmp)).toStrictEqual([]);
	},
	TIMEOUT,
);

describe('SIGKILL посреди прогона', () => {
	// Группа дочернего прогона, которой сигнал ещё не послан.
	let live: number | undefined;
	afterEach(() => {
		if (live === undefined) return;
		try {
			process.kill(-live, 'SIGKILL');
		} catch {
			// Группы уже нет: прогон завершился сам.
		}
		live = undefined;
	});

	test.each([
		{ name: 'сигнал процессу', sign: 1 },
		{ name: 'сигнал группе', sign: -1 },
	])(
		'каталога нет: $name',
		async ({ sign }) => {
			const { base, tmp, probe } = sandbox();
			const ready = join(base, 'ready');
			const child = spawn('bun', ['test', probe], {
				cwd: ROOT,
				env: testEnv({ TMPDIR: tmp, PRELOAD_READY: ready }),
				detached: true,
				stdio: 'ignore',
			});
			const pid = child.pid;
			if (pid === undefined) throw new Error('дочерний прогон не запустился');
			live = pid;
			const written = () => (existsSync(ready) ? readFileSync(ready, 'utf8') : '');
			await until(() => written().endsWith('\n'));
			const root = written().trim();
			expect(dirname(root)).toBe(tmp);
			expect(existsSync(root)).toBe(true);
			process.kill(sign * pid, 'SIGKILL');
			live = undefined;
			await until(() => !existsSync(root));
			expect(existsSync(root)).toBe(false);
			expect(readdirSync(tmp)).toStrictEqual([]);
		},
		TIMEOUT,
	);
});

test(
	'корень старше суток удаляет следующий прогон, остальное не трогает',
	() => {
		const { tmp, probe } = sandbox();
		for (const [name, hours] of [
			['stack-test-old000', 25],
			['stack-test-new000', 23],
			['other-old', 25],
		] as const) {
			mkdirSync(join(tmp, name, 'in'), { recursive: true });
			writeFileSync(join(tmp, name, 'in', 'f'), name);
			aged(join(tmp, name), hours);
		}
		// Не имя от mkdtemp: такое уборка не создавала и не трогает.
		writeFileSync(join(tmp, 'stack-test-file.log'), '');
		aged(join(tmp, 'stack-test-file.log'), 25);
		// Оба якоря имени: хвост длиннее шести знаков и чужое начало.
		for (const name of ['stack-test-results', 'my-stack-test-old000']) {
			mkdirSync(join(tmp, name));
			aged(join(tmp, name), 25);
		}
		const r = run(probe, tmp);
		expect(r.code, r.err).toBe(0);
		expect(readdirSync(tmp).toSorted()).toStrictEqual([
			'my-stack-test-old000',
			'other-old',
			'stack-test-file.log',
			'stack-test-new000',
			'stack-test-results',
		]);
	},
	TIMEOUT,
);

test(
	'сбой cat у сторожа не стирает корень живого прогона',
	() => {
		const { tmp, probe } = sandbox();
		const r = run(probe, tmp, [], fakeBin({ cat: 'exit 1' }).env);
		expect(r.code, r.err).toBe(0);
		// Такой корень остаётся уборке по возрасту.
		expect(readdirSync(tmp)).toStrictEqual([expect.stringMatching(/^stack-test-/)]);
	},
	TIMEOUT,
);

// uid 0 права не останавливают: удаление и чтение прошли бы, и проверять было бы нечего.
const root = process.getuid?.() === 0;

test.skipIf(root)(
	'старый корень, который не удаляется, прогон не роняет',
	() => {
		const { tmp, probe } = sandbox();
		const stuck = join(tmp, 'stack-test-lock00');
		const inner = join(stuck, 'in');
		mkdirSync(inner, { recursive: true });
		writeFileSync(join(inner, 'f'), '');
		chmodSync(inner, 0o555);
		aged(stuck, 25);
		try {
			const r = run(probe, tmp);
			expect(r.code, r.err).toBe(0);
		} finally {
			// Иначе корень самого набора останется на диске.
			if (existsSync(inner)) chmodSync(inner, 0o755);
		}
	},
	TIMEOUT,
);

test.skipIf(root)(
	'TMPDIR без права на чтение прогон не роняет',
	() => {
		const { tmp, probe } = sandbox();
		chmodSync(tmp, 0o333);
		try {
			const r = run(probe, tmp);
			expect(r.code, r.err).toBe(0);
		} finally {
			chmodSync(tmp, 0o755);
		}
		expect(readdirSync(tmp)).toStrictEqual([]);
	},
	TIMEOUT,
);

test('каждый каталог, откуда запускают bun test, подключает preload', () => {
	const tests = git(ROOT, 'ls-files', '*.test.ts').split('\n').filter(Boolean);
	const packages = tests
		.filter((path) => path.startsWith('packages/'))
		.map((path) => path.split('/').slice(0, 2).join('/'));
	const dirs = [...new Set(['.', ...packages])];
	expect(dirs).toEqual(expect.arrayContaining(['.', 'packages/engine', 'packages/repo-rules']));
	for (const dir of dirs) {
		const file = join(ROOT, dir, 'bunfig.toml');
		const config = (existsSync(file) ? Bun.TOML.parse(readFileSync(file, 'utf8')) : {}) as {
			test?: { preload?: string | string[] };
		};
		// Значение — путь или имя пакета: разрешается, как его разрешает bun из этого каталога.
		const preload = [config.test?.preload ?? []]
			.flat()
			.map((path) => realpathSync(Bun.resolveSync(path, join(ROOT, dir))));
		expect(preload, dir).toStrictEqual([
			realpathSync(join(ROOT, 'packages/engine/src/testkit-preload.ts')),
		]);
	}
});
