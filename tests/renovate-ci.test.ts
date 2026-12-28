// Пресеты Renovate этого репозитория против его CI: шаг проверяет каждый renovate/*.json5 валидатором той версии,
// которую запускает renovate.yml.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { fakeBin, git, repoDir, ROOT } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

const RENOVATE = '.github/workflows/renovate.yml';
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

function validatorStep(): { name?: string; run?: string } | undefined {
	const ci = parseYaml(read('.github/workflows/ci.yml')) as {
		jobs: { ci: { steps: { name?: string; run?: string }[] } };
	};
	return ci.jobs.ci.steps.find((s) => s.name === 'Renovate configs are valid');
}

test('CI: шаг «Renovate configs are valid» называет каждый renovate/*.json5', () => {
	const run = validatorStep()?.run;
	expect(run).toBeDefined();
	const files = git(ROOT, 'ls-files', '--', 'renovate')
		.split('\n')
		.filter((f) => f.endsWith('.json5'));
	expect(files.map((f) => basename(f))).toContain('automerge.json5');
	for (const f of files) expect(run?.split(/\s+/)).toContain(f);
});

// Мажор Renovate записан один раз — во входе action; шаг CI берёт его оттуда.
describe('CI: валидатор — той версии Renovate, которую запускает renovate.yml', () => {
	const text = read(RENOVATE);
	const runValidator = (renovateYml: string) =>
		runStep(validatorStep(), {
			cwd: repoDir({ [RENOVATE]: renovateYml }),
			env: fakeBin({ npx: String.raw`printf '%s\n' "$@"` }).env,
		});

	test('пакет renovate — с версией из renovate-version', () => {
		const jobs = (
			parseYaml(text) as {
				jobs: Record<string, { steps: { uses?: string; with?: Record<string, unknown> }[] }>;
			}
		).jobs;
		const action = Object.values(jobs)
			.flatMap((j) => j.steps)
			.find((s) => s.uses?.startsWith('renovatebot/github-action@'));
		const version = action?.with?.['renovate-version'] as string;
		expect(version).toMatch(/^\d+$/);
		const r = runValidator(text);
		expect(r.status).toBe(0);
		expect(r.stdout.split('\n')).toContain(`renovate@${version}`);
	});

	// Имена файлов без --no-global валидатор читает как глобальный конфиг и пропускает опции, негодные для репозитория.
	test('файлы проверяются как конфиги репозитория', () => {
		const r = runValidator(text);
		expect(r.status).toBe(0);
		expect(r.stdout.split('\n')).toContain('--no-global');
	});

	test.each([
		['входа нет', ''],
		['версия в двойных кавычках', '          renovate-version: "45"\n'],
		['версия без кавычек', '          renovate-version: 45\n'],
	])('%s — шаг красный, называет ожидаемую запись, валидатор не зовётся', (_name, line) => {
		const changed = text.replace(/^ *renovate-version:.*\n/m, line);
		expect(changed).not.toBe(text);
		const r = runValidator(changed);
		expect(r.status).not.toBe(0);
		expect(r.stdout).toBe('');
		expect(r.stderr).toContain("renovate-version: '<major>'");
	});
});

test('renovate-self.yml: Renovate каждый день в 06:00 UTC', () => {
	const wf = parseYaml(read('.github/workflows/renovate-self.yml')) as {
		on: { schedule: unknown };
	};
	expect(wf.on.schedule).toStrictEqual([{ cron: '0 6 * * *' }]);
});
