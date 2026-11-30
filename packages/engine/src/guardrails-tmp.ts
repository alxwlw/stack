// Корень временных каталогов группы Guardrails из окружения прогона: правило временного каталога рантайма
// под bun 1.4.5.
// Группа не читает процесс, поэтому корень берётся из того объекта окружения, который дал вызывающий,
// и вычисляется при каждом создании каталога.
export function tmpRoot(env: NodeJS.ProcessEnv): string {
	const path = env.TMPDIR || env.TMP || env.TEMP || '/tmp';
	return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}
