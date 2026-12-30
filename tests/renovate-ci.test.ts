// The Renovate presets of this repository against its CI: a step checks every renovate/*.json5 with the validator of the version
// that renovate.yml runs.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { fakeBin, repoDir, ROOT } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

const RENOVATE = '.github/workflows/renovate.yml';
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

function validatorStep(): { name?: string; run?: string } | undefined {
	const ci = parseYaml(read('.github/workflows/ci.yml')) as {
		jobs: { ci: { steps: { name?: string; run?: string }[] } };
	};
	return ci.jobs.ci.steps.find((s) => s.name === 'Renovate configs are valid');
}

test('CI: the "Renovate configs are valid" step names every renovate/*.json5', () => {
	const run = validatorStep()?.run;
	expect(run).toBeDefined();
	const files = readdirSync(join(ROOT, 'renovate')).filter((f) => f.endsWith('.json5'));
	expect(files).toContain('automerge.json5');
	for (const f of files) expect(run?.split(/\s+/)).toContain(`renovate/${f}`);
});

// The Renovate major is written once — in the input of the action; the CI step takes it from there.
describe('CI: the validator is of the Renovate version that renovate.yml runs', () => {
	const text = read(RENOVATE);
	const runValidator = (renovateYml: string) =>
		runStep(validatorStep(), {
			cwd: repoDir({ [RENOVATE]: renovateYml }),
			env: fakeBin({ npx: String.raw`printf '%s\n' "$@"` }).env,
		});

	test('the renovate package has the version from renovate-version', () => {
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

	// File names without --no-global the validator reads as a global config and lets through options that do not fit a repository.
	test('the files are checked as repository configs', () => {
		const r = runValidator(text);
		expect(r.status).toBe(0);
		expect(r.stdout.split('\n')).toContain('--no-global');
	});

	test.each([
		['no input', ''],
		['the version in double quotes', '          renovate-version: "45"\n'],
		['the version without quotes', '          renovate-version: 45\n'],
	])(
		'%s — the step is red, names the expected form, the validator is not called',
		(_name, line) => {
			const changed = text.replace(/^ *renovate-version:.*\n/m, line);
			expect(changed).not.toBe(text);
			const r = runValidator(changed);
			expect(r.status).not.toBe(0);
			expect(r.stdout).toBe('');
			expect(r.stderr).toContain("renovate-version: '<major>'");
		},
	);
});

test('renovate-self.yml: Renovate every day at 06:00 UTC', () => {
	const wf = parseYaml(read('.github/workflows/renovate-self.yml')) as {
		on: { schedule: unknown };
	};
	expect(wf.on.schedule).toStrictEqual([{ cron: '0 6 * * *' }]);
});
