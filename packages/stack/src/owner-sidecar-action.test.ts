import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import {
	containerId,
	parseEnv,
	readInputs,
	runnerNetwork,
	selfId,
	splitWords,
} from '../../../.github/actions/sidecar/lib.mjs';
import { fakeBin, ROOT } from '../../engine/src/testkit.ts';

const DIR = join(ROOT, '.github/actions/sidecar');

type Input = { description?: string; required?: boolean; default?: string };
type Action = {
	runs: Record<string, string>;
	inputs: Record<string, Input>;
	outputs: Record<string, { description?: string }>;
};
const action = (): Action => parseYaml(readFileSync(join(DIR, 'action.yml'), 'utf8')) as Action;

// Настоящий бинарь, а не шим proto: окружение шагов ниже собрано с нуля, и шиму его не хватит.
const NODE = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).stdout.trim();

// Подставной docker: пишет каждый вызов в журнал аргумент за аргументом и отвечает по FAKE_*.
const DOCKER = `
{ printf '[%s]' "$@"; echo; } >> "$FAKE_JOURNAL"
case "$1 $*" in
container\\ *NetworkSettings*)
	[ "$FAKE_NETWORKS" != killed ] || kill -9 $$
	[ -z "$FAKE_VANISH" ] || /bin/rm "$0"
	[ -n "$FAKE_NETWORKS" ] || { echo "No such container" >&2; exit 1; }
	echo "$FAKE_NETWORKS" ;;
container\\ *State*) echo "$FAKE_STATE" ;;
run\\ *)
	# «Демон»: create принят и доделывается, даже если CLI убьют.
	if [ -n "$FAKE_RUN_DAEMON" ]; then
		( sleep 3; : > "$FAKE_CREATED" ) </dev/null >/dev/null 2>&1 &
		exec sleep 5
	fi
	# Долгое скачивание: маркер — это контейнер, созданный уже после него.
	[ -z "$FAKE_RUN_SLEEP" ] || { sleep "$FAKE_RUN_SLEEP"; : > "$FAKE_CREATED"; }
	[ -z "$FAKE_RUN_ERR" ] || echo "$FAKE_RUN_ERR" >&2
	echo 0123abcd; exit "$FAKE_RUN_CODE" ;;
port\\ *)
	[ -n "$FAKE_PORT" ] || { echo "no public port" >&2; exit 1; }
	echo "$FAKE_PORT" ;;
exec\\ *)
	n=$(grep -c '^\\[exec\\]' "$FAKE_JOURNAL")
	# Молчащая проба: exec — чтобы убитый по пределу sh не оставил sleep с открытыми каналами.
	[ "$n" -le "$FAKE_EXEC_HANGS" ] && exec sleep 20
	[ -n "$FAKE_EXEC_HANG_FROM" ] && [ "$n" -ge "$FAKE_EXEC_HANG_FROM" ] && exec sleep 20
	[ -z "$FAKE_EXEC_FLOOD" ] || head -c "$FAKE_EXEC_FLOOD" /dev/zero
	[ -z "$FAKE_EXEC_DELAY" ] || sleep "$FAKE_EXEC_DELAY"
	[ "$n" -ge "$FAKE_EXEC_OK_FROM" ] && exit 0
	printf '%b' "$FAKE_EXEC_OUT" >&2; exit 2 ;;
logs\\ *)
	[ -z "$FAKE_LOGS_ERR" ] || echo "$FAKE_LOGS_ERR" >&2
	printf '::error::из лога\\nконец лога' ;;
rm\\ *)
	[ "$FAKE_RM_CODE" != killed ] || kill -9 $$
	[ "$FAKE_RM_CODE" = 0 ] || { echo "$FAKE_RM_ERR" >&2; exit "$FAKE_RM_CODE"; }
	# Как настоящий: имя удалённого в stdout, отсутствующий — код 0 без вывода.
	if [ -n "$FAKE_RUN_DAEMON" ]; then
		[ -e "$FAKE_CREATED" ] || exit 0
		/bin/rm "$FAKE_CREATED"
	fi
	[ -n "$FAKE_RM_GONE" ] || echo "$4" ;;
esac
`;

function runner(over: Record<string, string> = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'stack-sidecar-'));
	const files = {
		journal: join(dir, 'journal'),
		output: join(dir, 'output'),
		state: join(dir, 'state'),
	};
	for (const path of Object.values(files)) writeFileSync(path, '');
	const inputs = Object.fromEntries(
		Object.entries(action().inputs).map(([name, i]) => [
			`INPUT_${name.toUpperCase()}`,
			i.default ?? '',
		]),
	);
	const env: Record<string, string> = {
		PATH: `${fakeBin({ docker: DOCKER }).path}:/usr/bin:/bin`,
		HOME: dir,
		GITHUB_OUTPUT: files.output,
		GITHUB_STATE: files.state,
		GITHUB_REPOSITORY: 'acme/app',
		GITHUB_RUN_ID: '42',
		GITHUB_JOB: 'test',
		...inputs,
		INPUT_IMAGE: 'postgres:18-alpine',
		INPUT_PORT: '5432',
		'INPUT_HEALTH-CMD': 'pg_isready',
		FAKE_JOURNAL: files.journal,
		FAKE_NETWORKS: '{"ci-net":{}}',
		FAKE_STATE: 'true 0',
		FAKE_RUN_CODE: '0',
		FAKE_RUN_SLEEP: '',
		FAKE_RUN_ERR: '',
		FAKE_RUN_DAEMON: '',
		FAKE_RM_GONE: '',
		FAKE_VANISH: '',
		FAKE_CREATED: join(dir, 'created'),
		FAKE_LOGS_ERR: '',
		FAKE_EXEC_DELAY: '',
		FAKE_PORT: '127.0.0.1:32768',
		FAKE_EXEC_OK_FROM: '1',
		FAKE_EXEC_HANGS: '0',
		FAKE_EXEC_HANG_FROM: '',
		FAKE_EXEC_OUT: 'no response',
		FAKE_EXEC_FLOOD: '',
		FAKE_RM_CODE: '0',
		FAKE_RM_ERR: 'daemon busy',
		...over,
	};
	const calls = () => readFileSync(files.journal, 'utf8').split('\n').filter(Boolean);
	return {
		env,
		calls,
		called: (verb: string) => calls().filter((c) => c.startsWith(`[${verb}]`)),
		output: () => readFileSync(files.output, 'utf8'),
		name: () => /^name=(.*)$/m.exec(readFileSync(files.state, 'utf8'))?.[1] ?? '',
	};
}

type Runner = ReturnType<typeof runner>;

// Ждёт события в другом процессе; предел — чтобы отказ был утверждением теста, а не таймаутом раннера.
async function until(done: () => boolean) {
	const giveUp = Date.now() + 4000;
	while (!done() && Date.now() < giveUp) await Bun.sleep(10);
}

const start = (script: 'main' | 'post', env: Record<string, string>) =>
	Bun.spawn([NODE, join(DIR, `${script}.mjs`)], { env, stdout: 'pipe', stderr: 'pipe' });

async function step(script: 'main' | 'post', env: Record<string, string>) {
	const started = performance.now();
	const proc = start(script, env);
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, out, err, ms: performance.now() - started };
}

const errors = (out: string) => out.split('\n').filter((l) => l.startsWith('::error::sidecar: '));
const removal = (r: Runner) => `[rm][--force][--volumes][${r.name()}]`;

describe('sidecar: action.yml', () => {
	test('node24, main и post без post-if; входы, умолчания и выходы', () => {
		const { runs, inputs, outputs } = action();
		expect(runs).toEqual({ using: 'node24', main: 'main.mjs', post: 'post.mjs' });
		expect(Object.entries(inputs).map(([name, i]) => [name, i.required, i.default])).toStrictEqual([
			['image', true, undefined],
			['port', true, undefined],
			['env', false, ''],
			['options', false, ''],
			['args', false, ''],
			['health-cmd', false, ''],
			['health-url', false, ''],
			['timeout', false, '60'],
		]);
		expect(Object.keys(outputs)).toEqual(['host', 'port']);
	});
});

describe('sidecar: сеть и адрес', () => {
	test('раннер в контейнере: сеть раннера, host — имя контейнера, port — из входа', async () => {
		const r = runner();
		const res = await step('main', r.env);
		expect(res.code).toBe(0);
		const self = selfId(readFileSync('/proc/self/mountinfo', 'utf8'), hostname());
		expect(r.calls()[0]).toBe(
			`[container][inspect][--format][{{json .NetworkSettings.Networks}}][${self}]`,
		);
		expect(r.called('run')[0]).toContain('[--network][ci-net]');
		expect(r.called('run')[0]).not.toContain('[--publish]');
		expect(r.called('exec')).toEqual([`[exec][${r.name()}][sh][-c][pg_isready]`]);
		expect(r.called('port')).toEqual([]);
		expect(r.output()).toBe(`host=${r.name()}\nport=5432\n`);
		expect(res.out).toContain(`sidecar: ${r.name()} (postgres:18-alpine) ready in `);
		expect(res.out).toContain(`${r.name()}:5432`);
		expect(r.called('rm')).toEqual([]);
	});

	test.each([
		['на машине (inspect — код 1)', ''],
		['в контейнере с сетью host', '{"host":{}}'],
	])('раннер %s: порт публикуется на 127.0.0.1', async (_, networks) => {
		const r = runner({ FAKE_NETWORKS: networks });
		const res = await step('main', r.env);
		expect(res.code).toBe(0);
		expect(r.called('run')[0]).toContain('[--publish][127.0.0.1::5432]');
		expect(r.called('run')[0]).not.toContain('[--network]');
		expect(r.called('port')).toEqual([`[port][${r.name()}][5432/tcp]`]);
		expect(r.output()).toBe('host=127.0.0.1\nport=32768\n');
	});

	test('сети bridge и ci-net: берётся не bridge', async () => {
		const r = runner({ FAKE_NETWORKS: '{"bridge":{},"ci-net":{}}' });
		expect((await step('main', r.env)).code).toBe(0);
		expect(r.called('run')[0]).toContain('[--network][ci-net]');
	});

	test('только bridge: отказ, контейнер не запускается', async () => {
		const r = runner({ FAKE_NETWORKS: '{"bridge":{}}' });
		const res = await step('main', r.env);
		expect(res.code).toBe(1);
		expect(errors(res.out)).toEqual([
			'::error::sidecar: the runner is on the bridge network, where container names do not resolve: give it a network of its own',
		]);
		expect(r.called('run')).toEqual([]);
	});

	test('runnerNetwork: host — раннер на машине, без пригодной сети — отказ', () => {
		expect(runnerNetwork({ host: {} })).toBeUndefined();
		expect(runnerNetwork({ bridge: {}, a: {}, b: {} })).toBe('a');
		expect(() => runnerNetwork({})).toThrow('the runner is on the bridge network');
	});
});

describe('sidecar: docker run', () => {
	test('весь список аргументов: свои флаги, env, options, образ, args', async () => {
		const r = runner({
			INPUT_ENV: 'A=1',
			INPUT_OPTIONS: '--tmpfs /data:rw,size=1g --hostname db',
			INPUT_ARGS: "-c 'fsync=off'",
		});
		expect((await step('main', r.env)).code).toBe(0);
		expect(r.called('run')).toEqual([
			`[run][--detach][--name][${r.name()}][--label][stack.sidecar=acme/app/42/test]` +
				'[--network][ci-net][--env][A=1][--tmpfs][/data:rw,size=1g][--hostname][db]' +
				'[postgres:18-alpine][-c][fsync=off]',
		]);
	});

	test('значения env доходят дословно', async () => {
		const r = runner({ INPUT_ENV: '  A=b c\r\nB=x=y\nC="q"\n\n   \nD=$HOME\n' });
		expect((await step('main', r.env)).code).toBe(0);
		expect(r.called('run')[0]).toContain(
			'[ci-net][--env][A=b c][--env][B=x=y][--env][C="q"][--env][D=$HOME][postgres:18-alpine]',
		);
	});

	test('--network-alias — не --network: доходит до docker run', async () => {
		const r = runner({ INPUT_OPTIONS: '--network-alias db' });
		expect((await step('main', r.env)).code).toBe(0);
		expect(r.called('run')[0]).toContain('[--network-alias][db][postgres:18-alpine]');
	});

	test('имя контейнера случайное, метка из репозитория, прогона и джобы', async () => {
		const [a, b] = [runner(), runner()];
		await Promise.all([step('main', a.env), step('main', b.env)]);
		expect(a.name()).toMatch(/^stack-sidecar-[0-9a-f]{12}$/);
		expect(b.name()).toMatch(/^stack-sidecar-[0-9a-f]{12}$/);
		expect(a.name()).not.toBe(b.name());
		expect(a.called('run')[0]).toContain('[--label][stack.sidecar=acme/app/42/test]');
	});
});

describe('sidecar: готовность', () => {
	// Ждущие тесты идут разом: по очереди файл добавлял бы к прогону больше 10 с.
	// Они стоят подряд: обычный тест между ними разбил бы их на две очереди.
	test.concurrent('exec успешен с третьей пробы', async () => {
		const r = runner({ FAKE_EXEC_OK_FROM: '3' });
		const res = await step('main', r.env);
		expect(res.code).toBe(0);
		expect(r.called('exec')).toHaveLength(3);
		// Две паузы по 500 мс между тремя пробами.
		expect(res.ms).toBeGreaterThan(950);
		expect(Number(/ ready in (\d+\.\d) s: /.exec(res.out)?.[1])).toBeGreaterThanOrEqual(1);
		expect(r.output()).toBe(`host=${r.name()}\nport=5432\n`);
	});

	test.concurrent('health-url: 503 и редирект — ещё не готов, 200 — готов', async () => {
		const answers = [503, 302, 200];
		const paths: string[] = [];
		using server = Bun.serve({
			port: 0,
			hostname: '127.0.0.1',
			fetch: (req) => {
				const { pathname } = new URL(req.url);
				// Посторонний `GET /` в новый порт не должен съедать ответ из очереди.
				if (pathname === '/') return new Response(null, { status: 404 });
				paths.push(pathname);
				// Сюда ведёт редирект: пойди проба за ним, она сочла бы контейнер готовым на втором ответе.
				if (pathname === '/ok') return new Response('ok');
				return new Response('x', { status: answers.shift() ?? 500, headers: { location: '/ok' } });
			},
		});
		const r = runner({
			FAKE_NETWORKS: '',
			FAKE_PORT: `127.0.0.1:${server.port}`,
			'INPUT_HEALTH-CMD': '',
			'INPUT_HEALTH-URL': '/ready',
		});
		const res = await step('main', r.env);
		expect(res.code).toBe(0);
		expect(paths).toEqual(['/ready', '/ready', '/ready']);
		expect(r.called('exec')).toEqual([]);
		expect(r.output()).toBe(`host=127.0.0.1\nport=${server.port}\n`);
	});

	test.concurrent('fetch без кода ошибки: в отказе текст причины', async () => {
		// Порт 1 fetch не открывает сам: `bad port`, без cause.code.
		const r = runner({
			FAKE_NETWORKS: '',
			FAKE_PORT: '127.0.0.1:1',
			'INPUT_HEALTH-CMD': '',
			'INPUT_HEALTH-URL': '/ready',
			INPUT_TIMEOUT: '1',
		});
		const res = await step('main', r.env);
		expect(errors(res.out)).toEqual([
			'::error::sidecar: the container is not ready after 1 s; last probe: error code bad port',
		]);
	});

	test.concurrent.each([
		['SIGINT', 130],
		['SIGTERM', 143],
	] as const)(
		'%s во время docker run: запуск убит, контейнер не появляется',
		async (signal, code) => {
			const r = runner({ FAKE_RUN_SLEEP: '1' });
			const main = start('main', r.env);
			await until(() => r.called('run').length > 0);
			// Имя уже записано, хотя `docker run` ещё идёт.
			const name = r.name();
			expect(name).toMatch(/^stack-sidecar-/);
			main.kill(signal);
			expect(await main.exited).toBe(code);
			expect((await step('post', { ...r.env, STATE_name: name })).code).toBe(0);
			// Дольше «скачивания»: переживший отмену запуск успел бы оставить маркер.
			await Bun.sleep(1500);
			expect(existsSync(r.env.FAKE_CREATED as string)).toBe(false);
			expect(r.called('rm')).toEqual([`[rm][--force][--volumes][${name}]`]);
		},
	);

	test.concurrent('отмена после принятого create: post дожидается контейнера и удаляет', async () => {
		const r = runner({ FAKE_RUN_DAEMON: '1' });
		const main = start('main', r.env);
		await until(() => r.called('run').length > 0);
		main.kill('SIGINT');
		expect(await main.exited).toBe(130);
		const state = Object.fromEntries(
			readFileSync(r.env.GITHUB_STATE as string, 'utf8')
				.trim()
				.split('\n')
				.map((line) => [`STATE_${line.split('=')[0]}`, line.split('=')[1] as string]),
		);
		const res = await step('post', { ...r.env, ...state });
		expect(res.out).toBe(`sidecar: container ${r.name()} removed\n`);
		expect(existsSync(r.env.FAKE_CREATED as string)).toBe(false);
		expect(r.called('rm').length).toBeGreaterThan(1);
	});

	// Функция напрямую: post ждёт 10 с, и через него эти два случая удлинили бы файл.
	test.concurrent.each<[string, Record<string, string>, string]>([
		['не появился', { FAKE_RM_GONE: '1' }, 'sidecar: container stack-sidecar-abc has not shown up'],
		[
			'rm падает весь срок',
			{ FAKE_RM_CODE: '1' },
			'::warning::sidecar: container stack-sidecar-abc not removed: exit code 1, output: daemon busy; find it: docker ps --all --filter label=stack.sidecar',
		],
	])('уборка с ожиданием, контейнер %s: повторы до предела', async (_, over, line) => {
		const r = runner(over);
		const lib = JSON.stringify(join(DIR, 'lib.mjs'));
		const proc = Bun.spawn(
			[
				NODE,
				'--input-type=module',
				'--eval',
				`import { removeContainer } from ${lib}; await removeContainer('stack-sidecar-abc', 1500);`,
			],
			{ env: r.env, stdout: 'pipe' },
		);
		const started = performance.now();
		expect(await new Response(proc.stdout).text()).toBe(`${line}\n`);
		expect(performance.now() - started).toBeGreaterThan(1400);
		// Сразу, через секунду и на пределе.
		expect(r.called('rm')).toHaveLength(3);
	});

	test.concurrent('health-url: сервер молчит — проба не переживает timeout', async () => {
		using server = Bun.serve({
			port: 0,
			hostname: '127.0.0.1',
			fetch: () => new Promise<Response>(() => {}),
		});
		const r = runner({
			FAKE_NETWORKS: '',
			FAKE_PORT: `127.0.0.1:${server.port}`,
			'INPUT_HEALTH-CMD': '',
			'INPUT_HEALTH-URL': '/ready',
			INPUT_TIMEOUT: '1',
		});
		const res = await step('main', r.env);
		expect(res.code).toBe(1);
		expect(res.ms).toBeLessThan(4000);
		expect(errors(res.out)).toEqual([
			'::error::sidecar: the container is not ready after 1 s; last probe: error code TimeoutError',
		]);
		expect(r.calls()).toContain(removal(r));
	});

	test.concurrent('не готов за timeout: лог внутри stop-commands, удаление, последняя проба', async () => {
		const r = runner({
			INPUT_TIMEOUT: '1',
			INPUT_ENV: 'PASSWORD=s3cr3t-value',
			FAKE_EXEC_OK_FROM: '1000',
			FAKE_EXEC_OUT: 'no response\\n100%\\r\\n',
		});
		const res = await step('main', r.env);
		expect(res.code).toBe(1);
		expect(res.ms).toBeGreaterThan(950);
		expect(res.out).toMatch(
			/^::stop-commands::([0-9a-f]{32})\n::error::из лога\nконец лога\n::\1::\n/m,
		);
		expect(r.called('logs')).toEqual([`[logs][--tail][200][${r.name()}]`]);
		expect(r.calls()).toContain(removal(r));
		expect(errors(res.out)).toEqual([
			'::error::sidecar: the container is not ready after 1 s; last probe: exit code 2, output: no response%0A100%25',
		]);
		expect(res.out + res.err).not.toContain('s3cr3t-value');
		expect(r.output()).toBe('');
	});

	test.concurrent('exec молчит: проба не переживает остаток timeout', async () => {
		const r = runner({ INPUT_TIMEOUT: '1', FAKE_EXEC_HANGS: '1000' });
		const res = await step('main', r.env);
		expect(res.code).toBe(1);
		expect(res.ms).toBeLessThan(4000);
		expect(errors(res.out)).toEqual([
			'::error::sidecar: the container is not ready after 1 s; last probe: error code ETIMEDOUT',
		]);
	});

	test.concurrent('молчащая проба с полным пределом заменяет ответ прежней', async () => {
		const r = runner({ INPUT_TIMEOUT: '7', FAKE_EXEC_OK_FROM: '1000', FAKE_EXEC_HANG_FROM: '2' });
		const res = await step('main', r.env);
		expect(errors(res.out)).toEqual([
			'::error::sidecar: the container is not ready after 7 s; last probe: error code ETIMEDOUT',
		]);
	}, 15_000);

	test.concurrent('одна молчащая проба обрывается через 5 с, а не в конце timeout', async () => {
		const r = runner({ FAKE_EXEC_HANGS: '1' });
		const res = await step('main', r.env);
		expect(res.code).toBe(0);
		expect(r.called('exec')).toHaveLength(2);
		expect(res.ms).toBeGreaterThan(5000);
		expect(res.ms).toBeLessThan(8000);
	}, 15_000);

	test.concurrent('docker port не отвечает, а контейнер идёт: отказ по timeout с его выводом', async () => {
		const r = runner({ FAKE_NETWORKS: '', FAKE_PORT: '', INPUT_TIMEOUT: '1' });
		const res = await step('main', r.env);
		expect(res.code).toBe(1);
		expect(errors(res.out)).toEqual([
			'::error::sidecar: the container is not ready after 1 s; last probe: docker port: exit code 1, output: no public port',
		]);
		expect(r.called('exec')).toEqual([]);
	});

	test.concurrent.each([
		['1', '0.4'],
		['3', '0.2'],
		['5', '0.2'],
	])(
		'timeout %s, проба %s с: обрезанная остатком проба не затирает вывод настоящей',
		async (timeout, delay) => {
			const r = runner({
				INPUT_TIMEOUT: timeout,
				FAKE_EXEC_DELAY: delay,
				FAKE_EXEC_OK_FROM: '1000',
			});
			const res = await step('main', r.env);
			expect(errors(res.out)).toEqual([
				`::error::sidecar: the container is not ready after ${timeout} s; last probe: exit code 2, output: no response`,
			]);
		},
		15_000,
	);

	test('проверка с большим выводом и кодом 0 — готов', async () => {
		// Больше предела spawnSync по умолчанию (1 МБ): с ним успешная проба выглядела бы отказом.
		const r = runner({ FAKE_EXEC_FLOOD: '2000000', INPUT_TIMEOUT: '3' });
		const res = await step('main', r.env);
		expect(res.code).toBe(0);
		expect(r.called('exec')).toHaveLength(1);
	});

	test('::error:: из stderr лога контейнера остаётся внутри stop-commands', async () => {
		const r = runner({
			FAKE_STATE: 'false 1',
			FAKE_EXEC_OK_FROM: '1000',
			FAKE_LOGS_ERR: '::error::из stderr',
		});
		const res = await step('main', r.env);
		expect(res.out).toMatch(
			/^::stop-commands::([0-9a-f]{32})\n::error::из stderr\n::error::из лога\nконец лога\n::\1::\n/m,
		);
		expect(res.err).not.toContain('из stderr');
	});

	test('причина отказа из stderr docker run видна в логе шага', async () => {
		const r = runner({ FAKE_RUN_CODE: '125', FAKE_RUN_ERR: 'manifest unknown' });
		const res = await step('main', r.env);
		expect(res.err).toContain('manifest unknown');
	});

	test('контейнер остановился: отказ сразу, а не через timeout', async () => {
		const r = runner({ FAKE_EXEC_OK_FROM: '1000', FAKE_STATE: 'false 1' });
		const res = await step('main', r.env);
		expect(res.code).toBe(1);
		expect(res.ms).toBeLessThan(3000);
		expect(errors(res.out)).toEqual([
			'::error::sidecar: the container stopped before it was ready, exit code 1',
		]);
		expect(r.calls()).toContain(
			`[container][inspect][--format][{{.State.Running}} {{.State.ExitCode}}][${r.name()}]`,
		);
		expect(r.calls()).toContain(removal(r));
	});

	test('раннер на машине, контейнер умер до docker port: тот же отказ, проб нет', async () => {
		const r = runner({ FAKE_NETWORKS: '', FAKE_PORT: '', FAKE_STATE: 'false 3' });
		const res = await step('main', r.env);
		expect(res.code).toBe(1);
		expect(errors(res.out)).toEqual([
			'::error::sidecar: the container stopped before it was ready, exit code 3',
		]);
		expect(r.called('exec')).toEqual([]);
		expect(r.calls()).toContain(removal(r));
	});

	test('docker run упал: контейнер удалён, проб не было', async () => {
		const r = runner({ FAKE_RUN_CODE: '125' });
		const res = await step('main', r.env);
		expect(res.code).toBe(1);
		expect(errors(res.out)).toEqual(['::error::sidecar: docker run failed with code 125']);
		expect(r.calls()).toContain(removal(r));
		expect(r.called('exec')).toEqual([]);
	});
});

describe('sidecar: уборка', () => {
	test('main убит во время ожидания: post удаляет тот же контейнер', async () => {
		// Свой предел у main — timeout: прерванный прогон не оставит вечный процесс.
		const r = runner({ FAKE_EXEC_OK_FROM: '1000', INPUT_TIMEOUT: '20' });
		const main = start('main', r.env);
		await until(() => r.called('exec').length > 0);
		main.kill('SIGKILL');
		await main.exited;
		const name = r.name();
		expect(name).toMatch(/^stack-sidecar-/);
		expect(r.called('rm')).toEqual([]);
		const res = await step('post', { ...r.env, STATE_name: name });
		expect(res.code).toBe(0);
		expect(r.called('rm')).toEqual([`[rm][--force][--volumes][${name}]`]);
		expect(res.out).toBe(`sidecar: container ${name} removed\n`);
	});

	test('post после отказа main, который сам всё убрал: «is already gone», одним вызовом', async () => {
		const r = runner({ FAKE_RUN_CODE: '125' });
		const main = await step('main', r.env);
		expect(main.out).toContain(`sidecar: container ${r.name()} removed\n`);
		const res = await step('post', { ...r.env, STATE_name: r.name(), FAKE_RM_GONE: '1' });
		expect(res.out).toBe(`sidecar: container ${r.name()} is already gone\n`);
		expect(r.called('rm')).toHaveLength(2);
	});

	test('docker run не создал контейнер: main пишет «is already gone», а не «removed»', async () => {
		const r = runner({ FAKE_RUN_CODE: '125', FAKE_RM_GONE: '1' });
		const res = await step('main', r.env);
		expect(res.out).toContain(`sidecar: container ${r.name()} is already gone\n`);
		expect(r.called('rm')).toHaveLength(1);
	});

	test('после docker run SIGINT снова убивает main сразу', async () => {
		const r = runner({ FAKE_EXEC_OK_FROM: '1000', INPUT_TIMEOUT: '20' });
		const main = start('main', r.env);
		await until(() => r.called('exec').length > 0);
		main.kill('SIGINT');
		await main.exited;
		expect(main.signalCode).toBe('SIGINT');
	});

	test('post без STATE_name не зовёт docker', async () => {
		const r = runner();
		const res = await step('post', r.env);
		expect(res.code).toBe(0);
		expect(r.calls()).toEqual([]);
	});

	test('post: от длинного вывода docker в предупреждении остаются последние 500 знаков', async () => {
		const r = runner({ FAKE_RM_CODE: '1', FAKE_RM_ERR: `x${'a'.repeat(500)}` });
		const res = await step('post', { ...r.env, STATE_name: 'stack-sidecar-abc' });
		expect(res.out).toContain(`output: ${'a'.repeat(500)}; find it: `);
	});

	test('post: docker убит сигналом — в предупреждении его имя', async () => {
		const r = runner({ FAKE_RM_CODE: 'killed' });
		const res = await step('post', { ...r.env, STATE_name: 'stack-sidecar-abc' });
		expect(res.code).toBe(0);
		expect(res.out).toStartWith(
			'::warning::sidecar: container stack-sidecar-abc not removed: error code SIGKILL; find it: ',
		);
	});

	test('post: удалить не вышло — предупреждение, код 0', async () => {
		const r = runner({ FAKE_RM_CODE: '1' });
		const res = await step('post', { ...r.env, STATE_name: 'stack-sidecar-abc' });
		expect(res.code).toBe(0);
		expect(res.out).toBe(
			'::warning::sidecar: container stack-sidecar-abc not removed: exit code 1, output: daemon busy; find it: docker ps --all --filter label=stack.sidecar\n',
		);
	});
});

const BOTH = 'exactly one of health-cmd and health-url is needed';
const UNBALANCED = 'unclosed quote or a trailing \\';
const own = (flag: string) => `options: ${flag} is managed by the action, remove it`;

describe('sidecar: отказы до docker run', () => {
	test.each<[Record<string, string>, string]>([
		[{ INPUT_IMAGE: '' }, 'image: expected an image name, got ""'],
		[{ INPUT_IMAGE: 'a b' }, 'image: expected an image name, got "a b"'],
		[{ INPUT_IMAGE: '--privileged' }, 'image: expected an image name, got "--privileged"'],
		[{ INPUT_PORT: '0' }, 'port: expected an integer from 1 to 65535, got "0"'],
		[{ INPUT_PORT: '65536' }, 'port: expected an integer from 1 to 65535, got "65536"'],
		[{ INPUT_PORT: '80.5' }, 'port: expected an integer from 1 to 65535, got "80.5"'],
		[{ INPUT_TIMEOUT: '0' }, 'timeout: expected an integer number of seconds from 1, got "0"'],
		[{ INPUT_TIMEOUT: '1m' }, 'timeout: expected an integer number of seconds from 1, got "1m"'],
		[{ 'INPUT_HEALTH-URL': '/ready' }, BOTH],
		[{ 'INPUT_HEALTH-CMD': ' ' }, BOTH],
		[
			{ 'INPUT_HEALTH-CMD': '', 'INPUT_HEALTH-URL': 'ready' },
			'health-url: expected a path that starts with /, got "ready"',
		],
		[{ INPUT_OPTIONS: '--name db' }, own('--name')],
		[{ INPUT_OPTIONS: '--network=host' }, own('--network')],
		[{ INPUT_OPTIONS: '--net host' }, own('--net')],
		[{ INPUT_OPTIONS: '--tmpfs /d --rm' }, own('--rm')],
		[{ INPUT_OPTIONS: '--rm=false' }, own('--rm')],
		[{ INPUT_OPTIONS: "--label 'a" }, `options: ${UNBALANCED}`],
		[{ INPUT_ARGS: '-c x\\' }, `args: ${UNBALANCED}`],
		[{ INPUT_IMAGE: 'a%\r\nb' }, 'image: expected an image name, got "a%25%0D%0Ab"'],
	])('%j', async (over, text) => {
		const r = runner(over);
		const res = await step('main', r.env);
		expect(res.code).toBe(1);
		expect(errors(res.out)).toEqual([`::error::sidecar: ${text}`]);
		expect(r.calls()).toEqual([]);
	});

	test('строка env не разобрана: номер есть, самой строки нет', async () => {
		const r = runner({ INPUT_ENV: 'A=1\ns3cr3t-value' });
		const res = await step('main', r.env);
		expect(res.code).toBe(1);
		expect(errors(res.out)).toEqual(['::error::sidecar: env, line 2: expected NAME=value']);
		expect(res.out + res.err).not.toContain('s3cr3t-value');
		expect(r.calls()).toEqual([]);
	});

	test('inspect сетей не ответил: отказ, а не «раннер на машине»', async () => {
		const r = runner({ FAKE_NETWORKS: 'killed' });
		const res = await step('main', r.env);
		expect(res.code).toBe(1);
		expect(errors(res.out)).toEqual(['::error::sidecar: docker did not answer: SIGKILL']);
		expect(r.called('run')).toEqual([]);
	});

	test('docker пропал перед run: отказ называет ENOENT', async () => {
		const r = runner({ FAKE_VANISH: '1' });
		// В PATH только подставной: после его удаления настоящий docker машины найтись не должен.
		const res = await step('main', { ...r.env, PATH: r.env.PATH?.split(':')[0] as string });
		expect(res.code).toBe(1);
		expect(errors(res.out)).toEqual(['::error::sidecar: docker run failed with code ENOENT']);
		expect(r.called('run')).toEqual([]);
	});

	test('docker нет в PATH', async () => {
		const r = runner();
		const res = await step('main', { ...r.env, PATH: mkdtempSync(join(tmpdir(), 'stack-none-')) });
		expect(res.code).toBe(1);
		expect(errors(res.out)).toEqual(['::error::sidecar: there is no docker on the runner']);
	});
});

describe('sidecar: разбор', () => {
	test.each<[string, string[]]>([
		['  --a  b\t c ', ['--a', 'b', 'c']],
		["'a b' \"c d\" e'f g'h", ['a b', 'c d', 'ef gh']],
		['a \'\' "" b', ['a', '', '', 'b']],
		['a\\ b \\"c\\" $HOME "$HOME"', ['a b', '"c"', '$HOME', '$HOME']],
		['a\\\nb c\nd \\\n e', ['ab', 'c', 'd', 'e']],
		['"a\\"b \\\\ \\$ \\. \\\nz" \'x\\y\'', ['a"b \\ $ \\. z', 'x\\y']],
		// Слово из одного экранированного знака: само экранирование уже начало слова.
		['\\  x', [' ', 'x']],
		['', []],
	])('splitWords %j', (text, words) => {
		expect(splitWords('args', text)).toStrictEqual(words);
	});

	test('splitWords: открытая двойная кавычка с \\ в конце', () => {
		expect(() => splitWords('args', '"a\\')).toThrow(`args: ${UNBALANCED}`);
	});

	test('parseEnv: имя без пробелов и непустое', () => {
		expect(() => parseEnv('=x')).toThrow('env, line 1');
		expect(() => parseEnv('A B=x')).toThrow('env, line 1');
		expect(parseEnv('A=\nB= x ')).toStrictEqual(['A=', 'B= x ']);
	});

	test('readInputs: границы port и timeout проходят', () => {
		const env = { INPUT_IMAGE: ' nginx\n', INPUT_PORT: '1', INPUT_TIMEOUT: '1' };
		const inputs = readInputs({ ...env, 'INPUT_HEALTH-URL': '/' });
		expect([inputs.image, inputs.port, inputs.timeout]).toEqual(['nginx', 1, 1]);
		expect(readInputs({ ...env, INPUT_PORT: '65535', 'INPUT_HEALTH-URL': '/' }).port).toBe(65_535);
	});

	const id = 'ab12'.repeat(16);
	const mount = (root: string, point: string) =>
		`5296 5287 9:2 ${root} ${point} rw,relatime - ext4 /dev/md2 rw`;

	test('selfId: в контейнере — id из mountinfo, на машине — её имя', () => {
		const container = mount(`/var/lib/docker/containers/${id}/hostname`, '/etc/hostname');
		const machine = mount(`/var/lib/docker/containers/${id}/mounts/shm`, '/dev/shm');
		expect(selfId(container, 'custom-name')).toBe(id);
		expect(selfId(machine, 'custom-name')).toBe('custom-name');
	});

	test.each<[string, string, string | undefined]>([
		['контейнер', mount(`/var/lib/docker/containers/${id}/hostname`, '/etc/hostname'), id],
		[
			'сеть host',
			`${mount('/', '/')}\n${mount(`/var/lib/docker/containers/${id}/hostname`, '/etc/hostname')}\n`,
			id,
		],
		[
			'rootless',
			mount(`/home/u/.local/share/docker/containers/${id}/hostname`, '/etc/hostname'),
			id,
		],
		[
			'сама машина',
			mount(`/var/lib/docker/containers/${id}/mounts/shm`, `/var/lib/docker/x/${id}/shm`),
			undefined,
		],
		['чужая точка', mount(`/var/lib/docker/containers/${id}/hostname`, '/etc/hosts'), undefined],
	])('containerId: %s', (_, mountinfo, expected) => {
		expect(containerId(mountinfo)).toBe(expected);
	});
});
