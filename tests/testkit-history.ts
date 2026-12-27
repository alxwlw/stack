import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse as parseYaml } from 'yaml';

import { runStep } from '../packages/engine/src/testkit-step.ts';

// Шаг history из check.yml, запущенный в корне checkout потребителя. config — значение входа config.
export function historyStep(
	cwd: string,
	baseRef = 'main',
	config = '.stack.jsonc',
): { code: number | null; err: string } {
	const wf = parseYaml(
		readFileSync(join(import.meta.dir, '../.github/workflows/check.yml'), 'utf8'),
	) as { jobs: Record<string, { steps: { id?: string; run?: string }[] }> };
	const step = Object.values(wf.jobs)
		.flatMap((j) => j.steps)
		.find((s) => s.id === 'history');
	const r = runStep(step, {
		cwd,
		env: { ...process.env, GITHUB_BASE_REF: baseRef, CONFIG: config },
	});
	return { code: r.status, err: r.stderr };
}
