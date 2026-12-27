import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { fakeBin, repoDir } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

// Пресеты и канон-файл renovate.yml против workflow стека: шаг CI проверяет пресеты канона, канон и стек запускают
// Renovate по одному расписанию.
const ROOT = join(import.meta.dir, '..');

test('CI: шаг «Renovate configs are valid» называет каждый renovate/*.json5', () => {
	const ci = parseYaml(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
	const step = (ci.jobs.ci.steps as { name?: string; run?: string }[]).find(
		(s) => s.name === 'Renovate configs are valid',
	);
	expect(step?.run).toBeDefined();
	const files = readdirSync(join(ROOT, 'renovate')).filter((f) => f.endsWith('.json5'));
	expect(files).toContain('automerge.json5');
	for (const f of files) {
		expect(step?.run?.split(/\s+/)).toContain(`renovate/${f}`);
	}
});

// Мажор Renovate записан один раз — во входе action; шаг CI берёт его оттуда.
describe('CI: валидатор — той версии Renovate, которую запускает renovate.yml', () => {
	const RENOVATE = '.github/workflows/renovate.yml';
	const text = readFileSync(join(ROOT, RENOVATE), 'utf8');
	const runValidator = (renovateYml: string) => {
		const ci = parseYaml(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
		const step = (ci.jobs.ci.steps as { name?: string; run?: string }[]).find(
			(s) => s.name === 'Renovate configs are valid',
		);
		return runStep(step, {
			cwd: repoDir({ [RENOVATE]: renovateYml }),
			env: fakeBin({ npx: String.raw`printf '%s\n' "$@"` }).env,
		});
	};

	test('пакет renovate — с версией из renovate-version', () => {
		const jobs = parseYaml(text).jobs as Record<
			string,
			{ steps: { uses?: string; with?: Record<string, unknown> }[] }
		>;
		const action = Object.values(jobs)
			.flatMap((j) => j.steps)
			.find((s) => s.uses?.startsWith('renovatebot/github-action@'));
		const version = action?.with?.['renovate-version'];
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

describe('подключение', () => {
	test('renovate каждый день — у канона и у себя одно расписание', () => {
		for (const f of [
			'packages/stack/canon/files/workflow-renovate.yml',
			'.github/workflows/renovate-self.yml',
		]) {
			const wf = parseYaml(readFileSync(join(ROOT, f), 'utf8'));
			expect(wf.on.schedule).toStrictEqual([{ cron: '0 6 * * *' }]);
		}
	});
});
