// Вход команды под node (start.mjs): пробный вход во временном каталоге под bun отвечает тем, что велит
// PROBE_MODE, а под node зовёт start. Процессы ждём только по событию: строке stdout или выходу.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

import { expect, test } from 'bun:test';

import { bunEnv } from './start.mjs';
import { fakeBin, ROOT, testEnv } from './testkit.ts';
import { ACME_ENTRY, runAcme } from './testkit-acme.ts';

const TIMEOUT = 20_000;
// Настоящий бинарник node: обёртка менеджера версий приняла бы сигнал теста на себя.
const NODE = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).stdout.trim();
const START = join(ROOT, 'packages', 'engine', 'src', 'start.mjs');

// Таймер на 30 с — только страховка от осиротевшего ребёнка, тест его не ждёт.
const PROBE = `#!/usr/bin/env node
import { start } from '${START}';

if (process.versions.bun) {
	const mode = process.env.PROBE_MODE;
	if (mode === 'flood') {
		process.stdout.write('x'.repeat(200_000));
	} else if (mode === 'hold' || mode === 'catch') {
		if (mode === 'catch') {
			for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(7));
		}
		setTimeout(() => process.exit(99), 30_000);
		console.log('ready ' + process.pid);
	} else {
		console.log(JSON.stringify(process.argv.slice(2)));
		process.exitCode = Number(process.env.PROBE_CODE ?? '0');
	}
} else {
	await start(new URL('..', import.meta.url));
}
`;

const PACKAGE = mkdtempSync(join(tmpdir(), 'stack-start-'));
mkdirSync(join(PACKAGE, 'canon'));
mkdirSync(join(PACKAGE, 'src'));
writeFileSync(join(PACKAGE, 'canon', 'settings.json'), '{ "command": "acme" }\n');
const ENTRY = join(PACKAGE, 'src', 'cli.mjs');
writeFileSync(ENTRY, PROBE);

function run(args: string[], env: Record<string, string> = {}) {
	const r = spawnSync(NODE, [ENTRY, ...args], { env: testEnv(env), encoding: 'utf8' });
	return { code: r.status, out: r.stdout, err: r.stderr };
}

// PATH из одного каталога: в нём ссылка на node и то, что тест положит сам.
function bareDir(): string {
	const dir = mkdtempSync(join(tmpdir(), 'stack-path-'));
	symlinkSync(NODE, join(dir, 'node'));
	return dir;
}

test(
	'аргументы доходят до команды как есть: пробел, пустой, с флагом',
	() => {
		const r = run(['a b', '', '--x=1']);
		expect(r.out).toBe('["a b","","--x=1"]\n');
		expect(r.code).toBe(0);
	},
	TIMEOUT,
);

test.each([0, 1, 2])(
	'код выхода команды %d — код выхода входа',
	(code) => {
		expect(run([], { PROBE_CODE: String(code) }).code).toBe(code);
	},
	TIMEOUT,
);

test(
	'вывод 200000 байт доходит в канал целиком',
	() => {
		const r = spawnSync('sh', ['-c', '"$0" "$1" | wc -c', NODE, ENTRY], {
			env: testEnv({ PROBE_MODE: 'flood' }),
			encoding: 'utf8',
		});
		expect(r.stdout.trim()).toBe('200000');
	},
	TIMEOUT,
);

test(
	'bun нет на PATH: одна строка в stderr и код 2',
	() => {
		const r = run([], { PATH: bareDir() });
		expect(r.out).toBe('');
		expect(r.err).toBe(
			'acme needs Bun on PATH, and it is not there. Install it: https://bun.sh/docs/installation\n',
		);
		expect(r.code).toBe(2);
	},
	TIMEOUT,
);

test(
	'bun на PATH не запускается: строка с кодом ошибки и код 2',
	() => {
		const dir = bareDir();
		writeFileSync(join(dir, 'bun'), '#!/bin/sh\n');
		chmodSync(join(dir, 'bun'), 0o644);
		const r = run([], { PATH: dir });
		expect(r.out).toBe('');
		expect(r.err).toBe('acme could not start Bun: EACCES\n');
		expect(r.code).toBe(2);
	},
	TIMEOUT,
);

test(
	'обёртка bun без нужной версии: видны её текст и её код',
	() => {
		const r = run([], fakeBin({ bun: 'echo "not installed" >&2\nexit 7' }).env);
		expect(r.err).toBe('not installed\n');
		expect(r.code).toBe(7);
	},
	TIMEOUT,
);

// SIGPIPE node игнорирует: свой сигнал вход переживает, и код остаётся тот, что он задал заранее.
test(
	'ребёнок убит сигналом, который вход не убивает: код 128 + номер сигнала',
	() => {
		expect(run([], fakeBin({ bun: 'kill -PIPE $$' }).env).code).toBe(141);
	},
	TIMEOUT,
);

// Раскладка инструментов proto: <home>/tools/node/<версия>/bin и общий globals/bin рядом с версиями.
const TOOL = 'node';
const PROTO_HOME = realpathSync(mkdtempSync(join(tmpdir(), 'stack-proto-')));
const BIN = join(PROTO_HOME, 'tools', TOOL, '20.0.0', 'bin');
const GLOBALS = join(PROTO_HOME, 'tools', TOOL, 'globals', 'bin');
const PROTO_LINK = join(mkdtempSync(join(tmpdir(), 'stack-proto-link-')), 'proto');
mkdirSync(BIN, { recursive: true });
mkdirSync(GLOBALS, { recursive: true });
symlinkSync(PROTO_HOME, PROTO_LINK);

const paths = (...entries: string[]): string => entries.join(delimiter);
const shimmed = (PATH: string, version = '20.0.0') => ({
	PROTO_SHIM_NAME: TOOL,
	PROTO_NODE_VERSION: version,
	PATH,
	KEEP: '1',
});
const restored = (PATH: string) => ({ PROTO_SHIM_NAME: TOOL, PATH, KEEP: '1' });

test.each([
	[
		'каталог node и globals шима сняты, дальше стоявший остаётся',
		[BIN, GLOBALS, '/x', BIN],
		['/x', BIN],
	],
	['globals не следом за node — свой, остаётся', [BIN, '/x', GLOBALS], ['/x', GLOBALS]],
	['перед шимом встали другие каталоги', ['/x', BIN, GLOBALS, '/y'], ['/x', '/y']],
	[
		'PATH называет каталог через символическую ссылку',
		[
			join(PROTO_LINK, 'tools', TOOL, '20.0.0', 'bin'),
			join(PROTO_LINK, 'tools', TOOL, 'globals', 'bin'),
			'/x',
		],
		['/x'],
	],
])('окружение шима node: %s', (_name, before, after) => {
	const env = shimmed(paths(...before));
	expect(bunEnv(env, join(BIN, TOOL))).toStrictEqual(restored(paths(...after)));
	expect(env).toStrictEqual(shimmed(paths(...before)));
});

test('окружение шима node без PATH: переменная снята, PATH не появляется', () => {
	const env = { PROTO_SHIM_NAME: TOOL, PROTO_NODE_VERSION: '20.0.0' };
	expect(bunEnv(env, join(BIN, TOOL))).toStrictEqual({ PROTO_SHIM_NAME: TOOL });
});

test('окружение шима node, а запущен не он: переменная снята, PATH прежний', () => {
	const path = paths(BIN, GLOBALS, '/x');
	expect(bunEnv(shimmed(path, '24.0.0'), join(BIN, TOOL))).toStrictEqual(restored(path));
});

test.each<[string, Record<string, string>]>([
	['шима нет', { PROTO_NODE_VERSION: '20.0.0', PATH: BIN }],
	['шим другого инструмента', { PROTO_SHIM_NAME: 'pnpm', PROTO_NODE_VERSION: '20.0.0', PATH: BIN }],
	['шим node без своей версии', { PROTO_SHIM_NAME: TOOL, PATH: BIN }],
])('%s: окружение то же самое', (_name, env) => {
	const before = { ...env };
	const after = bunEnv(env, join(BIN, TOOL));
	expect(after).toBe(env);
	expect(after).toStrictEqual(before);
});

test(
	'bun получает окружение без того, что добавил шим node',
	() => {
		const bun = fakeBin({ bun: 'echo "${PROTO_NODE_VERSION-unset}"\necho "$PATH"' });
		const r = run([], {
			PROTO_SHIM_NAME: TOOL,
			// Каталог версии настоящего node — тот, что над его bin.
			PROTO_NODE_VERSION: basename(dirname(dirname(NODE))),
			PATH: paths(dirname(NODE), bun.env.PATH),
		});
		expect(r.out).toBe(`unset\n${bun.env.PATH}\n`);
		expect(r.code).toBe(0);
	},
	TIMEOUT,
);

const alive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

// Шлёт сигнал входу, когда ребёнок сказал, что готов; отвечает тем, чем кончился вход и жив ли ребёнок.
async function signalled(mode: 'catch' | 'hold', signal: NodeJS.Signals) {
	const parent = spawn(NODE, [ENTRY], {
		env: testEnv({ PROBE_MODE: mode }),
		stdio: ['ignore', 'pipe', 'inherit'],
	});
	const exit = once(parent, 'exit');
	let pid = 0;
	try {
		for await (const line of createInterface({ input: parent.stdout })) {
			pid = Number(/^ready (\d+)$/.exec(line)?.[1]);
			break;
		}
		parent.kill(signal);
		const [code, killedBy] = await exit;
		return { code, killedBy, ready: pid > 0, childAlive: alive(pid) };
	} finally {
		parent.kill('SIGKILL');
		if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL');
	}
}

test.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
	'%s входу доходит до ребёнка: ребёнок выходит с 7 — вход тоже',
	async (signal) => {
		expect(await signalled('catch', signal)).toStrictEqual({
			code: 7,
			killedBy: null,
			ready: true,
			childAlive: false,
		});
	},
	TIMEOUT,
);

test.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
	'%s убивает ребёнка — вход убит тем же сигналом, ребёнка не осталось',
	async (signal) => {
		expect(await signalled('hold', signal)).toStrictEqual({
			code: null,
			killedBy: signal,
			ready: true,
			childAlive: false,
		});
	},
	TIMEOUT,
);

test(
	'вход через ссылку из другого каталога, как из node_modules/.bin, находит свой канон',
	() => {
		const repo = mkdtempSync(join(tmpdir(), 'stack-link-repo-'));
		const link = join(mkdtempSync(join(tmpdir(), 'stack-link-')), 'acme');
		symlinkSync(ACME_ENTRY, link);
		const direct = runAcme(['check'], repo);
		const linked = spawnSync(NODE, [link, 'check'], {
			cwd: repo,
			env: testEnv(),
			encoding: 'utf8',
		});
		expect(direct.code).toBe(2);
		expect(direct.err).toContain('.acme.jsonc');
		expect(linked.stderr).toBe(direct.err);
		expect(linked.status).toBe(2);
	},
	TIMEOUT,
);
