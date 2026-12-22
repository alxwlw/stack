import { spawnSync, type SpawnSyncReturns } from 'node:child_process';

// Поля шага workflow или composite action, которые решают, как его запускать.
export type WorkflowStep = { run?: string; shell?: string };

// Запускает `run:` шага с флагами раннера: без `shell:` раннер зовёт `bash -e {0}`, с `shell: bash` —
// `bash --noprofile --norc -eo pipefail {0}`. Отличие одно: скрипт идёт через `-c`, а не файлом.
// Без `shell:` бывает только шаг workflow: в composite action GitHub требует его у каждого шага с `run:`
// (держит owner-testkit-step.test.ts).
// Окружение — ровно `env`: кому нужен process.env, добавляет его сам.
export function runStep(
	step: WorkflowStep | undefined,
	opts: { env: NodeJS.ProcessEnv; cwd?: string },
): SpawnSyncReturns<string> {
	if (!step?.run) throw new Error('шаг не запустить: у него нет run (или сам шаг не найден)');
	if (step.shell !== undefined && step.shell !== 'bash') {
		throw new Error(`runStep не знает shell: ${step.shell} — только bash или шаг без shell:`);
	}
	const flags = step.shell === 'bash' ? ['--noprofile', '--norc', '-e', '-o', 'pipefail'] : ['-e'];
	return spawnSync('bash', [...flags, '-c', step.run], {
		env: opts.env,
		cwd: opts.cwd,
		encoding: 'utf8',
	});
}
