import { spawnSync } from 'node:child_process';

import { GUARDRAIL_TOOLS, type GuardrailTool } from './guardrails-list.ts';
import type { GuardrailRun, GuardrailToolModule } from './guardrails-tool.ts';

// Общие типы группы guardrails. Внешние вызовы идут через один порт: боевой адаптер — spawnRunner
// ниже, окружение каждого вызова передаёт читатель, тесты подставляют значения.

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

// То, что ставит proto и что экспортирует setup action (пути *_BIN): записи списка, чей бинарник —
// пин proto под своим именем. Порядок списка.
export const PROTO_GUARDRAIL_TOOLS: readonly GuardrailTool[] = (
	GUARDRAIL_TOOLS as readonly GuardrailToolModule[]
)
	.filter((t) => 'proto' in t.binary && t.binary.proto === t.name)
	.map((t) => t.name as GuardrailTool);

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
