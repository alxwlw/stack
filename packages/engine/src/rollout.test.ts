import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import {
	consoleOutput,
	discover,
	exitCode,
	listConsumers,
	readWavePlan,
	runRollout,
	splitWaves,
} from './rollout.ts';
import {
	type Harness,
	harness,
	SECRETS,
	WORKFLOW,
	WORLD,
	type WorldInstallation,
} from './testkit-rollout.ts';

test('discover: репозитории всех установок, ref — default-ветка, токен — своей установки', async () => {
	const h = harness();
	const found = await discover(h.github, 'jwt', WORKFLOW);
	expect(found.consumers).toStrictEqual([
		{ repo: 'acme/app', ref: 'main', token: 'token-1' },
		{ repo: 'other-org/app', ref: 'dev', token: 'token-2' },
	]);
	expect(found.installations).toBe(2);
	expect(found.failed).toBe(0);
	expect(h.calls).toContain('isSyncActive:other-org/app:token-2');
});

test('discover: архивный и выключенный репозиторий пропущены, их workflow не запрашивается', async () => {
	const h = harness([
		{
			id: 1,
			repos: [
				{ fullName: 'acme/old', archived: true },
				{ fullName: 'acme/off', disabled: true },
				{ fullName: 'acme/app' },
			],
		},
	]);
	const found = await discover(h.github, 'jwt', WORKFLOW);
	expect(found.consumers.map((c) => c.repo)).toStrictEqual(['acme/app']);
	expect(h.calls.filter((c) => c.startsWith('isSyncActive'))).toStrictEqual([
		'isSyncActive:acme/app:token-1',
	]);
});

test('discover: репозиторий без активного workflow — не потребитель и не сбой', async () => {
	const h = harness([{ id: 1, repos: [{ fullName: 'acme/app', active: false }] }]);
	const found = await discover(h.github, 'jwt', WORKFLOW);
	expect(found.consumers).toStrictEqual([]);
	expect(found.failed).toBe(0);
});

test('discover: приостановленная установка пропущена — токен не запрашивается, в installations её нет', async () => {
	const h = harness([
		{ id: 1, suspended: true, repos: [{ fullName: 'acme/app' }] },
		{ id: 2, repos: [{ fullName: 'other-org/app', defaultBranch: 'dev' }] },
	]);
	const found = await discover(h.github, 'jwt', WORKFLOW);
	expect(found.installations).toBe(1);
	expect(found.failed).toBe(0);
	expect(found.consumers.map((c) => c.repo)).toStrictEqual(['other-org/app']);
	expect(h.calls).not.toContain('getInstallationToken:1');
});

test('discover: сбой токена одной установки — failed 1, остальные обойдены', async () => {
	const h = harness(WORLD, {
		getInstallationToken: async (id) => {
			if (id === 1) throw new Error('token failed for acme/app');
			return `token-${id}`;
		},
	});
	const found = await discover(h.github, 'jwt', WORKFLOW);
	expect(found.failed).toBe(1);
	expect(found.installations).toBe(2);
	expect(found.consumers.map((c) => c.repo)).toStrictEqual(['other-org/app']);
});

test('discover: сбой списка репозиториев одной установки — failed 1, остальные обойдены', async () => {
	const h = harness(WORLD);
	const real = h.github.getRepositories;
	h.github.getRepositories = async (token) => {
		if (token === 'token-1') throw new Error('list failed');
		return await real(token);
	};
	const found = await discover(h.github, 'jwt', WORKFLOW);
	expect(found.failed).toBe(1);
	expect(found.consumers.map((c) => c.repo)).toStrictEqual(['other-org/app']);
});

test('discover: сбой запроса workflow — failed 1, а не «не потребитель»', async () => {
	const h = harness([{ id: 1, repos: [{ fullName: 'acme/broken' }, { fullName: 'acme/app' }] }], {
		isSyncActive: async (repo) => {
			if (repo === 'acme/broken') throw new Error('workflow failed');
			return true;
		},
	});
	const found = await discover(h.github, 'jwt', WORKFLOW);
	expect(found.failed).toBe(1);
	expect(found.consumers.map((c) => c.repo)).toStrictEqual(['acme/app']);
});

test('discover: ошибка getInstallations пробрасывается', async () => {
	const h = harness(WORLD, {
		getInstallations: async () => {
			throw new Error('installations failed');
		},
	});
	await expect(discover(h.github, 'jwt', WORKFLOW)).rejects.toThrow('installations failed');
});

test('runRollout: default-ветка dev — dispatch с ref dev', async () => {
	const h = harness();
	await runRollout({ VERSION: 'v1.2.3', ...SECRETS }, h.github, h.out, WORKFLOW);
	expect(h.dispatched).toStrictEqual([
		{ consumer: { repo: 'acme/app', ref: 'main', token: 'token-1' }, version: '1.2.3' },
		{ consumer: { repo: 'other-org/app', ref: 'dev', token: 'token-2' }, version: '1.2.3' },
	]);
});

test('runRollout: счётчики в log и summary одной строкой', async () => {
	const h = harness();
	const result = await runRollout({ VERSION: '1.2.3', ...SECRETS }, h.github, h.out, WORKFLOW);
	expect(result).toStrictEqual({ installations: 2, consumers: 2, dispatched: 2, failed: 0 });
	expect(h.logs).toEqual(['installations: 2, consumers: 2, dispatched: 2, failed: 0']);
	expect(h.summaries).toEqual(['installations: 2, consumers: 2, dispatched: 2, failed: 0']);
});

test('runRollout: сбой dispatch одного потребителя не мешает остальным, failed складывается со сбоями обхода', async () => {
	const world: WorldInstallation[] = [
		{ id: 1, repos: [{ fullName: 'acme/app' }, { fullName: 'acme/second' }] },
		{ id: 2, repos: [{ fullName: 'other-org/app' }] },
		{ id: 3, repos: [{ fullName: 'third/app' }] },
	];
	const h = harness(world, {
		getInstallationToken: async (id) => {
			if (id === 3) throw new Error('token failed');
			return `token-${id}`;
		},
	});
	const real = h.github.dispatchSync;
	h.github.dispatchSync = async (consumer, version) => {
		if (consumer.repo === 'acme/second') throw new Error('dispatch failed');
		await real(consumer, version, WORKFLOW);
	};
	const result = await runRollout({ VERSION: '1.2.3', ...SECRETS }, h.github, h.out, WORKFLOW);
	expect(result).toStrictEqual({ installations: 3, consumers: 3, dispatched: 2, failed: 2 });
	expect(h.dispatched.map((d) => d.consumer.repo)).toStrictEqual(['acme/app', 'other-org/app']);
});

// Публичный репозиторий: имена репозиториев не должны попасть в вывод, даже когда ошибки обхода и
// вызова несут имя репозитория в сообщении.
test('runRollout: ни имён репозиториев, ни текста ошибок в log и summary', async () => {
	const name = 'acme/secret-internal-name';
	const world: WorldInstallation[] = [
		{ id: 1, repos: [{ fullName: name }] },
		{ id: 2, repos: [{ fullName: 'a/b' }] },
		{ id: 3, repos: [{ fullName: 'c/d' }] },
		{ id: 4, repos: [{ fullName: 'e/f' }, { fullName: 'g/h' }] },
	];
	const h = harness(world, {
		getInstallationToken: async (id) => {
			if (id === 2) throw new Error(`token for ${name}`);
			return `token-${id}`;
		},
		getRepositories: async (token) => {
			if (token === 'token-3') throw new Error(`list for ${name}`);
			return token === 'token-4'
				? [
						{ fullName: 'e/f', defaultBranch: 'main', archived: false, disabled: false },
						{ fullName: 'g/h', defaultBranch: 'main', archived: false, disabled: false },
					]
				: [{ fullName: name, defaultBranch: 'main', archived: false, disabled: false }];
		},
		isSyncActive: async (repo) => {
			if (repo === 'e/f') throw new Error(`workflow for ${name}`);
			return true;
		},
		dispatchSync: async () => {
			throw new Error(`dispatch to ${name} failed`);
		},
	});
	const result = await runRollout({ VERSION: '1.2.3', ...SECRETS }, h.github, h.out, WORKFLOW);
	expect(result).toStrictEqual({ installations: 4, consumers: 2, dispatched: 0, failed: 5 });
	expect(h.logs).toEqual(['installations: 4, consumers: 2, dispatched: 0, failed: 5']);
	const printed = [...h.logs, ...h.summaries].join('\n');
	expect(printed).not.toContain('secret-internal-name');
	expect(printed).not.toContain('token');
});

test('exitCode: 1 при failed > 0 и при consumers = 0, иначе 0', () => {
	expect(exitCode({ consumers: 2, failed: 0 })).toBe(0);
	expect(exitCode({ consumers: 2, failed: 1 })).toBe(1);
	expect(exitCode({ consumers: 0, failed: 0 })).toBe(1);
});

test('runRollout: нет секретов — ошибка до вызова GitHub', async () => {
	const h = harness();
	await expect(runRollout({ VERSION: '1.2.3' }, h.github, h.out, WORKFLOW)).rejects.toThrow(
		'STACK_BOT_APP_ID/STACK_BOT_PRIVATE_KEY are not set',
	);
	expect(h.calls).toEqual([]);
});

test('runRollout: VERSION с префиксом v доходит до dispatch без него', async () => {
	const h = harness([{ id: 1, repos: [{ fullName: 'acme/app' }] }]);
	await runRollout({ VERSION: 'v1.2.3', ...SECRETS }, h.github, h.out, WORKFLOW);
	expect(h.dispatched.map((d) => d.version)).toEqual(['1.2.3']);
	expect(h.calls).toEqual([
		'signAppJwt',
		'getInstallations',
		'getInstallationToken:1',
		'getRepositories:token-1',
		'isSyncActive:acme/app:token-1',
		'dispatchSync:acme/app',
	]);
});

test('consoleOutput: summary дописывает строку в файл GITHUB_STEP_SUMMARY', () => {
	const dir = mkdtempSync(join(tmpdir(), 'rollout-'));
	try {
		const path = join(dir, 'summary.md');
		consoleOutput(path).summary('x');
		expect(readFileSync(path, 'utf8')).toBe('x\n');
		consoleOutput(path).summary('y');
		expect(readFileSync(path, 'utf8')).toBe('x\ny\n');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('runRollout: JWT подписывается ключами из env и доходит до обмена токена', async () => {
	const h = harness([{ id: 1, repos: [] }]);
	await runRollout(
		{ VERSION: '1.2.3', STACK_BOT_APP_ID: '77', STACK_BOT_PRIVATE_KEY: 'pem-x' },
		h.github,
		h.out,
		WORKFLOW,
	);
	expect(h.args).toEqual(['sign:77:pem-x', 'token:1:jwt']);
});

test('runRollout: не хватает одного из секретов — ошибка до вызова GitHub', async () => {
	for (const env of [{ STACK_BOT_APP_ID: '1' }, { STACK_BOT_PRIVATE_KEY: 'pem' }]) {
		const h = harness();
		await expect(
			runRollout({ VERSION: '1.2.3', ...env }, h.github, h.out, WORKFLOW),
		).rejects.toThrow('are not set');
		expect(h.calls).toEqual([]);
	}
});

test('runRollout: VERSION не задан — ошибка о теге, а не TypeError, до вызова GitHub', async () => {
	const h = harness();
	await expect(runRollout({ ...SECRETS }, h.github, h.out, WORKFLOW)).rejects.toThrow(
		'not a version tag',
	);
	expect(h.calls).toEqual([]);
});

test('consoleOutput: log печатает строку в console.log', () => {
	const lines: string[] = [];
	const original = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		consoleOutput(undefined).log('hello');
	} finally {
		console.log = original;
	}
	expect(lines).toEqual(['hello']);
});

test('consoleOutput: без пути summary ничего не пишет и не падает', () => {
	expect(() => consoleOutput(undefined).summary('x')).not.toThrow();
});

test('listConsumers: имена по алфавиту и счётчики в log, dispatch и summary не вызваны, VERSION не нужна', async () => {
	const h = harness([
		{ id: 2, repos: [{ fullName: 'other-org/app' }] },
		{ id: 1, repos: [{ fullName: 'acme/app' }] },
	]);
	const discovery = await listConsumers(SECRETS, h.github, h.out, WORKFLOW);
	expect(h.logs).toEqual([
		'acme/app',
		'other-org/app',
		'installations: 2, consumers: 2, failed: 0',
	]);
	expect(h.summaries).toEqual([]);
	expect(h.calls.some((c) => c.startsWith('dispatchSync'))).toBe(false);
	expect(discovery.consumers.map((c) => c.repo).toSorted()).toEqual(['acme/app', 'other-org/app']);
});

test('listConsumers: токен установки не попадает в log', async () => {
	const h = harness();
	await listConsumers(SECRETS, h.github, h.out, WORKFLOW);
	expect(h.logs.join('\n')).not.toContain('token-');
});

test('listConsumers: GITHUB_ACTIONS в окружении — отказ до вызова GitHub, ничего не напечатано', async () => {
	for (const value of ['true', '']) {
		const h = harness();
		await expect(
			listConsumers({ ...SECRETS, GITHUB_ACTIONS: value }, h.github, h.out, WORKFLOW),
		).rejects.toThrow('--list prints repository names and does not run in CI');
		expect(h.calls).toEqual([]);
		expect(h.logs).toEqual([]);
	}
});

test('listConsumers: нет одного из секретов — ошибка до вызова GitHub', async () => {
	for (const env of [{ STACK_BOT_APP_ID: '1' }, { STACK_BOT_PRIVATE_KEY: 'pem' }, {}]) {
		const h = harness();
		await expect(listConsumers(env, h.github, h.out, WORKFLOW)).rejects.toThrow(
			'STACK_BOT_APP_ID/STACK_BOT_PRIVATE_KEY are not set',
		);
		expect(h.calls).toEqual([]);
	}
});

const FIVE: WorldInstallation[] = [
	{
		id: 1,
		repos: ['a', 'b', 'c', 'd', 'e'].map((n) => ({ fullName: `acme/${n}` })),
	},
];

// Пауза пишется в тот же журнал вызовов, что и dispatch: видно, между какими вызовами она стоит.
function recordingWait(h: Harness): (ms: number) => Promise<void> {
	return async (ms) => {
		h.calls.push(`wait:${ms}`);
	};
}

test('readWavePlan: пусто и не задано — значения по умолчанию', () => {
	expect(readWavePlan({})).toStrictEqual({ size: 4, pauseMinutes: 15 });
	expect(readWavePlan({ ROLLOUT_WAVE_SIZE: '', ROLLOUT_WAVE_PAUSE_MINUTES: '' })).toStrictEqual({
		size: 4,
		pauseMinutes: 15,
	});
	expect(readWavePlan({ ROLLOUT_WAVE_SIZE: '6', ROLLOUT_WAVE_PAUSE_MINUTES: '0' })).toStrictEqual({
		size: 6,
		pauseMinutes: 0,
	});
});

test('readWavePlan: не целое, со знаком, с пробелами и размер 0 — ошибка с именем переменной', () => {
	for (const bad of ['abc', '-1', ' 4', '4.5', '0', '1e1']) {
		expect(() => readWavePlan({ ROLLOUT_WAVE_SIZE: bad })).toThrow(
			`ROLLOUT_WAVE_SIZE must be an integer >= 1, got '${bad}'`,
		);
	}
	expect(() => readWavePlan({ ROLLOUT_WAVE_PAUSE_MINUTES: '-5' })).toThrow(
		"ROLLOUT_WAVE_PAUSE_MINUTES must be an integer >= 0, got '-5'",
	);
});

test('splitWaves: порядок сохраняется, последняя волна — остаток', () => {
	expect(splitWaves([1, 2, 3, 4, 5], 2)).toStrictEqual([[1, 2], [3, 4], [5]]);
	expect(splitWaves([1, 2], 4)).toStrictEqual([[1, 2]]);
	expect(splitWaves([], 4)).toStrictEqual([]);
});

test('runRollout: волны по размеру, пауза в мс только между волнами, строки волн без имён', async () => {
	const h = harness(FIVE);
	const env = {
		VERSION: '1.2.3',
		ROLLOUT_WAVE_SIZE: '2',
		ROLLOUT_WAVE_PAUSE_MINUTES: '3',
		...SECRETS,
	};
	const result = await runRollout(env, h.github, h.out, WORKFLOW, recordingWait(h));
	expect(h.calls.filter((c) => c.startsWith('dispatchSync') || c.startsWith('wait'))).toStrictEqual(
		[
			'dispatchSync:acme/a',
			'dispatchSync:acme/b',
			'wait:180000',
			'dispatchSync:acme/c',
			'dispatchSync:acme/d',
			'wait:180000',
			'dispatchSync:acme/e',
		],
	);
	expect(result).toStrictEqual({ installations: 1, consumers: 5, dispatched: 5, failed: 0 });
	expect(h.logs).toStrictEqual([
		'wave 1/3: dispatched 2, failed 0',
		'pause 3 min before wave 2/3',
		'wave 2/3: dispatched 2, failed 0',
		'pause 3 min before wave 3/3',
		'wave 3/3: dispatched 1, failed 0',
		'installations: 1, consumers: 5, dispatched: 5, failed: 0',
	]);
	expect(h.summaries).toStrictEqual(['installations: 1, consumers: 5, dispatched: 5, failed: 0']);
});

test('runRollout: сбой в волне считается в её строке и в итоге, следующая волна идёт', async () => {
	const h = harness(FIVE);
	const real = h.github.dispatchSync;
	h.github.dispatchSync = async (consumer, version) => {
		if (consumer.repo === 'acme/b') throw new Error('dispatch failed for acme/b');
		await real(consumer, version, WORKFLOW);
	};
	const env = {
		VERSION: '1.2.3',
		ROLLOUT_WAVE_SIZE: '2',
		ROLLOUT_WAVE_PAUSE_MINUTES: '1',
		...SECRETS,
	};
	const result = await runRollout(env, h.github, h.out, WORKFLOW, recordingWait(h));
	expect(result).toStrictEqual({ installations: 1, consumers: 5, dispatched: 4, failed: 1 });
	expect(h.logs[0]).toBe('wave 1/3: dispatched 1, failed 1');
	expect(h.dispatched.map((d) => d.consumer.repo)).toStrictEqual([
		'acme/a',
		'acme/c',
		'acme/d',
		'acme/e',
	]);
	expect(h.logs.join('\n')).not.toContain('acme');
});

test('runRollout: пауза 0 — волны без ожидания', async () => {
	const h = harness(FIVE);
	const env = {
		VERSION: '1.2.3',
		ROLLOUT_WAVE_SIZE: '2',
		ROLLOUT_WAVE_PAUSE_MINUTES: '0',
		...SECRETS,
	};
	await runRollout(env, h.github, h.out, WORKFLOW, recordingWait(h));
	expect(h.calls.filter((c) => c.startsWith('wait'))).toStrictEqual([]);
	expect(h.logs.filter((l) => l.startsWith('pause'))).toStrictEqual([]);
	expect(h.dispatched).toHaveLength(5);
});

test('runRollout: по умолчанию до четырёх потребителей — одна волна, ни паузы, ни строк о волнах', async () => {
	const h = harness();
	await runRollout({ VERSION: '1.2.3', ...SECRETS }, h.github, h.out, WORKFLOW, recordingWait(h));
	expect(h.calls.filter((c) => c.startsWith('wait'))).toStrictEqual([]);
	expect(h.logs).toStrictEqual(['installations: 2, consumers: 2, dispatched: 2, failed: 0']);
});

test('runRollout: неверный размер волны — ошибка до вызова GitHub', async () => {
	const h = harness();
	await expect(
		runRollout(
			{ VERSION: '1.2.3', ROLLOUT_WAVE_SIZE: 'four', ...SECRETS },
			h.github,
			h.out,
			WORKFLOW,
			recordingWait(h),
		),
	).rejects.toThrow("ROLLOUT_WAVE_SIZE must be an integer >= 1, got 'four'");
	expect(h.calls).toStrictEqual([]);
});
