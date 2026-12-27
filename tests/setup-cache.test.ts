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
	const step = action.runs.steps.find((s) => s.uses?.startsWith('moonrepo/setup-toolchain@'));
	if (!step) throw new Error('setup action has no moonrepo/setup-toolchain step');
	return step;
}

describe('setup: кэш тулчейна', () => {
	test('кэш Actions включён только на GitHub-hosted раннере', () => {
		// На self-hosted ~/.proto живёт между джобами, а restore из Azure Blob шёл 10–18 мин (2026-11-30).
		expect(toolchainStep().with?.cache).toBe("${{ runner.environment == 'github-hosted' }}");
	});
});
