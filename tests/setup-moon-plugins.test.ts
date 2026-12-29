import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

// moon качает плагины toolchains с ghcr.io/moonrepo, а тот отвечает 403. Переменная переводит его на релизы GitHub.
type Step = { name?: string; uses?: string; run?: string; shell?: string };

const { steps } = (
	parseYaml(readFileSync(join(ROOT, '.github/actions/setup/action.yml'), 'utf8')) as {
		runs: { steps: Step[] };
	}
).runs;
const step = steps.find((s) => s.run?.includes('MOON_PLUGINS_USE_URL_DIST'));

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Что шаг дописал в GITHUB_ENV при таком окружении джоба. */
function exported(env: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), 'stack-moon-'));
	dirs.push(dir);
	const file = join(dir, 'github-env');
	writeFileSync(file, 'BEFORE=1\n');
	const r = runStep(step, {
		cwd: dir,
		env: { PATH: process.env.PATH ?? '', GITHUB_ENV: file, ...env },
	});
	expect({ status: r.status, log: r.stdout + r.stderr }).toStrictEqual({ status: 0, log: '' });
	return readFileSync(file, 'utf8');
}

test.each([
	['переменной нет', {}],
	['переменная пустая', { MOON_PLUGINS_USE_URL_DIST: '' }],
])('джоб получает плагины moon из релизов GitHub: %s', (_, env) => {
	expect(exported(env)).toBe('BEFORE=1\nMOON_PLUGINS_USE_URL_DIST=true\n');
});

test.each(['true', 'false'])('значение, заданное джобом, остаётся: %s', (value) => {
	expect(exported({ MOON_PLUGINS_USE_URL_DIST: value })).toBe('BEFORE=1\n');
});

test('шаг один и стоит раньше setup-toolchain', () => {
	const at = steps.indexOf(step as Step);
	expect(at).toBeGreaterThan(-1);
	expect(at).toBeLessThan(steps.findIndex((s) => s.uses?.startsWith('titon/setup-toolchain@')));
	expect(steps.filter((s) => s.run?.includes('MOON_PLUGINS_USE_URL_DIST'))).toHaveLength(1);
});
