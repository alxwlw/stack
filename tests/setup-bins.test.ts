import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { PROTO_GUARDRAIL_TOOLS } from '../packages/engine/src/guardrails-port.ts';
import { ROOT } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

type Step = { name?: string; run?: string };

// The setup step whose run writes *_BIN to GITHUB_ENV.
function binsStep(): Step & { run: string } {
	const action = parseYaml(
		readFileSync(join(ROOT, '.github/actions/setup/action.yml'), 'utf8'),
	) as { runs: { steps: Step[] } };
	const step = action.runs.steps.find(
		(s): s is Step & { run: string } => s.run?.includes('_BIN=') === true,
	);
	if (!step) throw new Error('setup action has no step writing _BIN=');
	return step;
}

describe('setup: paths to the guardrails binaries', () => {
	const tmp: string[] = [];
	afterAll(() => {
		for (const d of tmp) rmSync(d, { recursive: true, force: true });
	});

	test('the loop list equals the tools of the guardrails group that proto installs', () => {
		const m = /for tool in ([a-z ]+); do/.exec(binsStep().run);
		expect(m?.[1]?.trim().split(/\s+/)).toEqual([...PROTO_GUARDRAIL_TOOLS]);
	});

	test('run exports *_BIN only for the tools from .prototools', () => {
		const dir = mkdtempSync(join(tmpdir(), 'stack-bins-'));
		tmp.push(dir);
		const stub = join(dir, 'stub');
		spawnSync('mkdir', [stub]);
		writeFileSync(join(stub, 'proto'), '#!/bin/sh\necho /x/$2\n');
		chmodSync(join(stub, 'proto'), 0o755);
		writeFileSync(join(dir, '.prototools'), 'actionlint = "1.0.0"\ngitleaks = "2.0.0"\n');
		const env = join(dir, 'github-env');
		writeFileSync(env, '');
		const r = runStep(binsStep(), {
			cwd: dir,
			env: { ...process.env, PATH: `${stub}:${process.env.PATH}`, GITHUB_ENV: env },
		});
		expect(r.status).toBe(0);
		expect(readFileSync(env, 'utf8').split('\n').filter(Boolean)).toEqual([
			'ACTIONLINT_BIN=/x/actionlint',
			'GITLEAKS_BIN=/x/gitleaks',
		]);
	});
});
