import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';

type Step = { uses?: string; with?: Record<string, unknown> };

function toolchainStep(): Step {
	const action = parseYaml(
		readFileSync(join(ROOT, '.github/actions/setup/action.yml'), 'utf8'),
	) as { runs: { steps: Step[] } };
	const step = action.runs.steps.find((s) => s.uses?.startsWith('titon/setup-toolchain@'));
	if (!step) throw new Error('setup action has no titon/setup-toolchain step');
	return step;
}

describe('setup: toolchain cache', () => {
	test('the Actions cache is on only on a GitHub-hosted runner', () => {
		// On self-hosted ~/.proto lives between jobs, and a restore from Azure Blob took 10–18 min (2026-11-30).
		expect(toolchainStep().with?.cache).toBe("${{ runner.environment == 'github-hosted' }}");
	});
});
