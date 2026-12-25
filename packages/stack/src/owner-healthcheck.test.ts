import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';

// Файл канона запускается с места: отсюда `ioredis` находится в node_modules пакета.
const SCRIPT = join(import.meta.dir, '..', 'canon', 'files', 'scripts', 'healthcheck.mjs');
const PASSWORD = 's3cret-pw';
const USER = 'hcuser';
const WRONGPASS = '-WRONGPASS invalid username-password pair or user is disabled.\r\n';

const INFO = '# Server\r\nredis_version:7.4.0\r\nloading:0\r\n';
const HELLO = '%2\r\n+server\r\n+redis\r\n+proto\r\n:3\r\n';

/** Первый целиком пришедший массив RESP и число его байт; undefined — команда ещё не дошла. */
function parseCommand(data: Buffer): { args: string[]; size: number } | undefined {
	let offset = 0;
	const line = (): string | undefined => {
		const end = data.indexOf('\r\n', offset);
		if (end === -1) return undefined;
		const text = data.toString('utf8', offset, end);
		offset = end + 2;
		return text;
	};
	const count = line();
	if (count === undefined) return undefined;
	const args: string[] = [];
	for (let i = 0; i < Number(count.slice(1)); i++) {
		const length = line();
		if (length === undefined) return undefined;
		const end = offset + Number(length.slice(1));
		if (data.length < end + 2) return undefined;
		args.push(data.toString('utf8', offset, end));
		offset = end + 2;
	}
	return { args, size: offset };
}

// AUTH приходит отдельной командой или внутри `hello 3`
const isAuth = (word: string): boolean => word.toLowerCase() === 'auth';

/**
 * Сервер RESP в процессе теста: запоминает команды. Чужое подключение не в счёт: на машине
 * разработчика есть программы, которые опрашивают каждый новый порт по HTTP.
 */
function redisServer(
	keys: string[],
	refuse: (args: string[]) => string | undefined = () => undefined,
) {
	const commands: string[][] = [];
	const reply = (args: string[]): string => {
		const [name = '', key = ''] = args;
		const refusal = refuse(args);
		if (refusal !== undefined) return refusal;
		switch (name.toLowerCase()) {
			case 'hello':
				return HELLO;
			case 'info':
				return `$${Buffer.byteLength(INFO)}\r\n${INFO}\r\n`;
			case 'exists':
				return `:${keys.includes(key) ? 1 : 0}\r\n`;
			default:
				return '+OK\r\n';
		}
	};
	const server = Bun.listen<{ pending: Buffer }>({
		hostname: '127.0.0.1',
		port: 0,
		socket: {
			open(socket) {
				socket.data = { pending: Buffer.alloc(0) };
			},
			data(socket, chunk) {
				let pending = Buffer.concat([socket.data.pending, chunk]);
				// Команда Redis — массив RESP; всё прочее не от клиента Redis.
				if (!pending.toString('latin1').startsWith('*')) {
					socket.end();
					return;
				}
				for (let next = parseCommand(pending); next; next = parseCommand(pending)) {
					commands.push(next.args);
					socket.write(reply(next.args));
					pending = pending.subarray(next.size);
				}
				socket.data.pending = pending;
			},
		},
	});
	return {
		port: String(server.port),
		commands,
		stop: () => server.stop(true),
	};
}

/** Отказ на AUTH, отдельной командой или внутри `hello 3`. */
const wrongPassword = (args: string[]): string | undefined =>
	args.some(isAuth) ? WRONGPASS : undefined;

/** Redis до 6: не знает `hello`, а в тексте отказа повторяет аргументы — имя и пароль. */
const beforeRedis6 = (args: string[]): string | undefined => {
	const [name = '', ...rest] = args;
	if (!['hello', 'auth'].includes(name.toLowerCase())) return undefined;
	const echoed = rest.map((arg) => `'${arg}'`).join(' ');
	return `-ERR unknown command '${name}', with args beginning with: ${echoed}\r\n`;
};

/** Отказ на одну команду строкой ошибки Redis; остальное сервер принимает. */
const refusing =
	(...refusals: Array<[command: string, error: string]>) =>
	([name = '']: string[]): string | undefined => {
		const error = refusals.find(([command]) => command === name.toLowerCase())?.[1];
		return error === undefined ? undefined : `-${error}\r\n`;
	};

const NOPERM = `NOPERM User ${USER} has no permissions to run this command`;
const SELECT_WARNING = 'healthcheck warning: SELECT refused (ERR), database 0 was asked\n';

// Заглушка `ioredis`: среда предупреждает с адресом, следом падает соединение.
const WARNING_STUB = `export default class Redis {
	on() {}
	async connect() {
		process.emitWarning(process.env.REDIS_URL, 'DeprecationWarning');
		await new Promise(setImmediate);
		throw new Error(process.env.REDIS_URL);
	}
	disconnect() {}
}
`;

// Заглушка `ioredis`, который соединяется и после отказа AUTH: так ведёт себя часть версий 5.
const AUTH_STUB = `export default class Redis {
	on(event, listener) {
		this.listener = listener;
	}
	async connect() {
		const error = new Error('WRONGPASS invalid username-password pair');
		this.listener(Object.assign(error, { name: 'ReplyError', command: { name: 'auth' } }));
	}
	async exists() {
		throw new Error('Connection is closed.');
	}
	disconnect() {}
}
`;

/**
 * Порт, на котором никто не слушает: он ниже диапазона, из которого порты раздаются сами, поэтому
 * к моменту подключения его не займёт чужой сервер, как занял бы только что освобождённый.
 */
const CLOSED_PORT = '1';

describe.each(['node', 'bun'])('healthcheck.mjs под %s', (runtime) => {
	let redis: ReturnType<typeof redisServer>;
	// Пустой каталог: bun читает `.env` из рабочего каталога.
	let cwd = '';

	beforeAll(() => {
		cwd = mkdtempSync(join(tmpdir(), 'stack-healthcheck-'));
	});
	afterAll(() => {
		rmSync(cwd, { recursive: true, force: true });
	});
	beforeEach(() => {
		redis = redisServer(['sg:service:healthy:api', 'sg:service:healthy:plugin:chat:gateway']);
	});
	afterEach(() => {
		redis.stop();
	});

	// Окружение — только PATH, HOME и заданное тестом: REDIS_* разработчика до скрипта не доходят.
	// Запуск асинхронный: синхронный остановил бы сервер.
	async function healthcheck(args: string[], env: Record<string, string> = {}, script = SCRIPT) {
		const child = Bun.spawn([runtime, script, ...args], {
			cwd,
			env: {
				PATH: process.env.PATH ?? '',
				HOME: process.env.HOME ?? '',
				REDIS_HOST: '127.0.0.1',
				REDIS_PORT: redis.port,
				...env,
			},
			stdout: 'pipe',
			stderr: 'pipe',
			timeout: 4000,
		});
		const [code, stdout, stderr] = await Promise.all([
			child.exited,
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		return { code, stdout, stderr };
	}

	// Адрес, имя и пароль не попадают ни в один из потоков: их хранит health log контейнера.
	// Обе формы вывода — целиком: ни строки сверх причины.
	function expectReason(
		r: { stdout: string; stderr: string },
		reason: string,
		...secrets: string[]
	): void {
		expectHidden(r, ...secrets);
		expect(r.stdout).toBe('');
		expect(r.stderr).toBe(`healthcheck error: ${reason}\n`);
	}

	function expectHidden(r: { stdout: string; stderr: string }, ...secrets: string[]): void {
		for (const secret of ['redis://', USER, ...secrets]) {
			expect(r.stdout + r.stderr).not.toContain(secret);
		}
	}

	const commandAt = (name: string): number =>
		redis.commands.findIndex(([first = '']) => first.toLowerCase() === name);
	const sent = (name: string): string[] | undefined => redis.commands[commandAt(name)];
	const authAt = (): number => redis.commands.findIndex((args) => args.some(isAuth));
	const authArgs = (): string[] | undefined => {
		const args = redis.commands[authAt()];
		return args?.slice(args.findIndex(isAuth) + 1);
	};

	test('ключ есть — код 0', async () => {
		const r = await healthcheck(['api']);
		expect(r.code, r.stderr).toBe(0);
		expect(sent('exists')).toEqual(['exists', 'sg:service:healthy:api']);
		// база по умолчанию — 0, `select` для неё не нужен
		expect(sent('select')).toBeUndefined();
	});

	test('ключа нет — код 1', async () => {
		const r = await healthcheck(['worker']);
		expect(r.code, r.stderr).toBe(1);
		expect(sent('exists')).toEqual(['exists', 'sg:service:healthy:worker']);
		expect(r.stderr).toBe('');
	});

	test('составное имя сервиса входит в ключ как есть', async () => {
		const r = await healthcheck(['plugin:chat:gateway']);
		expect(r.code, r.stderr).toBe(0);
		expect(sent('exists')).toEqual(['exists', 'sg:service:healthy:plugin:chat:gateway']);
	});

	test.each(['127.0.0.1', 'localhost'])(
		'соединение с %s отклонено — код 1 и код ошибки',
		async (host) => {
			const r = await healthcheck(['api'], { REDIS_HOST: host, REDIS_PORT: CLOSED_PORT });
			expect(r.code, r.stderr).toBe(1);
			expectReason(r, 'ECONNREFUSED', host);
		},
	);

	test('REDIS_URL, который не разбирается, не печатается', async () => {
		const r = await healthcheck(['api'], {
			REDIS_URL: `redis://${USER}:SEC/RETPW@127.0.0.1:6379/0`,
		});
		expect(r.code, r.stderr).toBe(1);
		expectReason(r, 'REDIS_URL is not a valid URL', 'SEC', 'RETPW', '127.0.0.1');
	});

	test('соединение по URL с паролем отклонено — пароль не печатается', async () => {
		const r = await healthcheck(['api'], {
			REDIS_URL: `redis://${USER}:${PASSWORD}@127.0.0.1:${CLOSED_PORT}/0`,
		});
		expect(r.code, r.stderr).toBe(1);
		expectReason(r, 'ECONNREFUSED', PASSWORD, '127.0.0.1');
	});

	test.each(['REDIS_URL', 'REDIS_USERNAME'])(
		'отказ AUTH через %s — пароль не печатается',
		async (source) => {
			const denying = redisServer([], wrongPassword);
			try {
				const env: Record<string, string> =
					source === 'REDIS_URL'
						? { REDIS_URL: `redis://${USER}:${PASSWORD}@127.0.0.1:${denying.port}/0` }
						: { REDIS_PORT: denying.port, REDIS_USERNAME: USER, REDIS_PASSWORD: PASSWORD };
				const r = await healthcheck(['api'], env);
				expect(denying.commands.find((args) => args.some(isAuth))).toContain(PASSWORD);
				expect(r.code, r.stderr).toBe(1);
				expectReason(r, 'WRONGPASS', PASSWORD, '127.0.0.1');
			} finally {
				denying.stop();
			}
		},
	);

	test('другая схема в REDIS_URL — адрес не печатается', async () => {
		const r = await healthcheck(['api'], {
			REDIS_URL: `http://${USER}:SECRETPW@127.0.0.1:1`,
		});
		expect(r.code, r.stderr).toBe(1);
		// ioredis читает такой адрес как путь к сокету
		expectReason(r, 'ENOENT', 'SECRETPW', '127.0.0.1');
	});

	test('имя пользователя, прочитанное как хост, не печатается', async () => {
		const r = await healthcheck(['api'], {
			REDIS_URL: `redis://${USER}:1234/RETPW@127.0.0.1:1`,
		});
		expect(r.code, r.stderr).toBe(1);
		expectHidden(r, '1234', 'RETPW', '127.0.0.1');
		expect(r.stdout).toBe('');
		// какой из двух кодов — решает резолвер машины
		expect(r.stderr).toMatch(/^healthcheck error: (ENOTFOUND|EAI_AGAIN)\n$/);
	});

	test('старый Redis повторяет AUTH в тексте отказа — печатается только ERR', async () => {
		const old = redisServer([], beforeRedis6);
		try {
			const r = await healthcheck(['api'], {
				REDIS_PORT: old.port,
				REDIS_USERNAME: USER,
				REDIS_PASSWORD: PASSWORD,
			});
			expect(old.commands.find(([name = '']) => isAuth(name))).toContain(PASSWORD);
			expect(r.code, r.stderr).toBe(1);
			expectReason(r, 'ERR', PASSWORD, '127.0.0.1');
		} finally {
			old.stop();
		}
	});

	test('отказ без кода в тексте — connection failed', async () => {
		const odd = redisServer([], (args) =>
			args.some(isAuth) ? `-Denied for ${args.join(' ')}\r\n` : undefined,
		);
		try {
			const r = await healthcheck(['api'], {
				REDIS_PORT: odd.port,
				REDIS_USERNAME: USER,
				REDIS_PASSWORD: PASSWORD,
			});
			expect(r.code, r.stderr).toBe(1);
			expectReason(r, 'connection failed', PASSWORD, 'Denied', '127.0.0.1');
		} finally {
			odd.stop();
		}
	});

	/** Копия файла канона рядом с подставным `ioredis`. */
	function stubbed(source: string): string {
		const root = mkdtempSync(join(cwd, 'stub-'));
		const module = join(root, 'node_modules', 'ioredis');
		mkdirSync(module, { recursive: true });
		writeFileSync(join(module, 'package.json'), '{"type":"module","exports":"./index.js"}');
		writeFileSync(join(module, 'index.js'), source);
		const script = join(root, 'healthcheck.mjs');
		copyFileSync(SCRIPT, script);
		return script;
	}

	test('ошибка не от SELECT после соединения — без предупреждения, причина своя', async () => {
		const r = await healthcheck(['api'], {}, stubbed(AUTH_STUB));
		expect(r.code, r.stderr).toBe(1);
		expectReason(r, 'WRONGPASS');
	});

	test.each(['', '--throw-deprecation'])(
		'предупреждение среды с адресом не печатается (NODE_OPTIONS=%s)',
		async (options) => {
			const script = stubbed(WARNING_STUB);
			const r = await healthcheck(
				['api'],
				{ REDIS_URL: `redis://${USER}:${PASSWORD}@127.0.0.1:1`, NODE_OPTIONS: options },
				script,
			);
			expect(r.code, r.stderr).toBe(1);
			expectReason(r, 'connection failed', PASSWORD, '127.0.0.1');
		},
	);

	test('отказ INFO называет пользователя — вывод пуст', async () => {
		const limited = redisServer(['sg:service:healthy:api'], refusing(['info', NOPERM]));
		try {
			const r = await healthcheck(['api'], {
				REDIS_PORT: limited.port,
				REDIS_USERNAME: USER,
				REDIS_PASSWORD: PASSWORD,
			});
			expect(limited.commands.map(([name]) => name)).toContain('info');
			expect(r.code, r.stderr).toBe(0);
			expect(r.stdout + r.stderr).toBe('');
		} finally {
			limited.stop();
		}
	});

	test('DEBUG ioredis не печатает адрес и AUTH', async () => {
		const r = await healthcheck(['api'], {
			DEBUG: 'ioredis:*',
			REDIS_USERNAME: USER,
			REDIS_PASSWORD: PASSWORD,
		});
		expect(authArgs()).toEqual([USER, PASSWORD]);
		expect(r.code, r.stderr).toBe(0);
		expect(r.stdout + r.stderr).toBe('');
	});

	test('отказ SELECT — предупреждение, ключ спрошен в базе 0', async () => {
		const single = redisServer(
			['sg:service:healthy:api'],
			refusing(['select', 'ERR DB index is out of range']),
		);
		try {
			const r = await healthcheck(['api'], { REDIS_PORT: single.port, REDIS_DB: '3' });
			expect(single.commands).toContainEqual(['select', '3']);
			expect(r.code, r.stderr).toBe(0);
			expect(r.stdout).toBe('');
			expect(r.stderr).toBe(SELECT_WARNING);
		} finally {
			single.stop();
		}
	});

	test('после отказа SELECT поздняя ошибка называет свою причину', async () => {
		const single = redisServer(
			[],
			refusing(['select', 'ERR DB index is out of range'], ['exists', NOPERM]),
		);
		try {
			const r = await healthcheck(['api'], { REDIS_PORT: single.port, REDIS_DB: '3' });
			expect(r.code, r.stderr).toBe(1);
			expect(r.stdout).toBe('');
			expect(r.stderr).toBe(`${SELECT_WARNING}healthcheck error: NOPERM\n`);
		} finally {
			single.stop();
		}
	});

	test('отказ EXISTS после соединения — первое слово ответа', async () => {
		const limited = redisServer([], refusing(['exists', NOPERM]));
		try {
			const r = await healthcheck(['api'], { REDIS_PORT: limited.port });
			expect(r.code, r.stderr).toBe(1);
			expectReason(r, 'NOPERM', '127.0.0.1');
		} finally {
			limited.stop();
		}
	});

	test('без имени сервиса — код 2, к серверу не подключается', async () => {
		const r = await healthcheck([]);
		expect(r.code, r.stderr).toBe(2);
		expect(r.stderr).toContain('usage: healthcheck.mjs <service-name>');
		expect(redis.commands).toEqual([]);
	});

	test('REDIS_URL важнее REDIS_HOST и REDIS_PORT', async () => {
		const r = await healthcheck(['api'], {
			REDIS_URL: `redis://127.0.0.1:${redis.port}`,
			REDIS_PORT: CLOSED_PORT,
			REDIS_USERNAME: 'probe',
			REDIS_PASSWORD: PASSWORD,
			REDIS_DB: '3',
		});
		expect(r.code, r.stderr).toBe(0);
		expect(sent('exists')).toEqual(['exists', 'sg:service:healthy:api']);
		expect(sent('select')).toBeUndefined();
		expect(redis.commands.flat().filter((word) => word.toLowerCase() === 'auth')).toEqual([]);
	});

	test('REDIS_HOST задаёт адрес', async () => {
		const r = await healthcheck(['api'], { REDIS_HOST: 'healthcheck.invalid' });
		expect(r.code, r.stderr).toBe(1);
		expect(r.stderr).toContain('healthcheck error:');
		expect(redis.commands).toEqual([]);
	});

	test('без REDIS_HOST — localhost', async () => {
		const r = await healthcheck(['api'], { REDIS_HOST: '' });
		expect(r.code, r.stderr).toBe(0);
		expect(sent('exists')).toEqual(['exists', 'sg:service:healthy:api']);
	});

	test('пустой REDIS_URL — не задан', async () => {
		const r = await healthcheck(['api'], { REDIS_URL: '' });
		expect(r.code, r.stderr).toBe(0);
		expect(sent('exists')).toEqual(['exists', 'sg:service:healthy:api']);
	});

	test('пароль без имени пользователя не уходит', async () => {
		const r = await healthcheck(['api'], { REDIS_PASSWORD: PASSWORD });
		expect(r.code, r.stderr).toBe(0);
		expect(sent('exists')).toEqual(['exists', 'sg:service:healthy:api']);
		const words = redis.commands.flat();
		expect(words.filter((word) => word.toLowerCase() === 'auth')).toEqual([]);
		expect(words.filter((word) => word.includes(PASSWORD))).toEqual([]);
	});

	test('пароль с именем пользователя уходит до exists', async () => {
		const r = await healthcheck(['api'], { REDIS_USERNAME: 'probe', REDIS_PASSWORD: PASSWORD });
		expect(r.code, r.stderr).toBe(0);
		expect(authArgs()).toEqual(['probe', PASSWORD]);
		expect(authAt()).toBeLessThan(commandAt('exists'));
	});

	test('имя без пароля уходит с пустым паролем', async () => {
		const r = await healthcheck(['api'], { REDIS_USERNAME: 'probe' });
		expect(r.code, r.stderr).toBe(0);
		expect(authArgs()).toEqual(['probe', '']);
	});

	test('REDIS_DB выбирает базу до exists', async () => {
		const r = await healthcheck(['api'], { REDIS_DB: '3' });
		expect(r.code, r.stderr).toBe(0);
		expect(sent('select')).toEqual(['select', '3']);
		expect(commandAt('select')).toBeLessThan(commandAt('exists'));
	});

	test('CLIENT MAINT_NOTIFICATIONS не отправляется', async () => {
		const r = await healthcheck(['api']);
		expect(r.code, r.stderr).toBe(0);
		expect(sent('exists')).toEqual(['exists', 'sg:service:healthy:api']);
		const words = redis.commands.flat().map((word) => word.toUpperCase());
		expect(words).not.toContain('MAINT_NOTIFICATIONS');
	});
});
