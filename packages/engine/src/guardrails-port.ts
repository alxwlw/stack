import { spawnSync } from 'node:child_process';

// Общие типы группы guardrails. Внешние вызовы идут через один порт: боевой адаптер — spawnRunner
// ниже, окружение каждого вызова передаёт читатель, тесты подставляют значения.

export interface GuardrailRun {
	code: number;
	out: string;
	err: string;
}

// cwd — каталог процесса; без него корень репозитория (spawnRunner). env — полное окружение
// запуска: порт его не правит.
export type GuardrailRunner = (
	cmd: string,
	argv: string[],
	cwd: string | undefined,
	env: NodeJS.ProcessEnv,
) => GuardrailRun;

// Запуск с окружением группы (его собирает читатель); extra идёт поверх.
export type GuardrailLaunch = (
	cmd: string,
	argv: string[],
	cwd?: string,
	extra?: Readonly<Record<string, string>>,
) => GuardrailRun;

export interface GuardrailsPort {
	run: GuardrailRunner;
	// Окружение прогона без поправок инструментов.
	env: NodeJS.ProcessEnv;
}

// То, что ставит proto и что экспортирует setup action (пути *_BIN).
export const PROTO_GUARDRAIL_TOOLS = ['actionlint', 'shellcheck', 'gitleaks', 'hadolint'] as const;
export type ProtoTool = (typeof PROTO_GUARDRAIL_TOOLS)[number] | 'uv';
// Порядок находок и пометок.
export const GUARDRAIL_TOOLS = [
	'actionlint',
	'shellcheck',
	'gitleaks',
	'hadolint',
	'markdownlint-cli2',
	'yamllint',
] as const;
export type GuardrailTool = (typeof GUARDRAIL_TOOLS)[number];

export interface GuardrailViolation {
	tool: GuardrailTool;
	rule: string;
	path: string;
	line: number;
	message: string;
}

export interface Unavailable {
	unavailable: string;
}

// Первая непустая строка stderr (обрезанная), иначе `exited with <code>`.
export function failureReason(run: GuardrailRun): string {
	const first = run.err
		.split('\n')
		.map((l) => l.trim())
		.find((l) => l !== '');
	return first ?? `exited with ${run.code}`;
}

// Адаптер порта: процесс в корне репозитория (или в cwd вызова) с данным окружением как есть.
// Не запустился — код -1 и причина в stderr.
export function spawnRunner(root: string): GuardrailRunner {
	return (cmd, argv, cwd, env) => {
		const r = spawnSync(cmd, argv, {
			cwd: cwd ?? root,
			env,
			encoding: 'utf8',
			maxBuffer: 1 << 30,
		});
		if (r.error) return { code: -1, out: '', err: `${cmd}: ${r.error.message}` };
		return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
	};
}
