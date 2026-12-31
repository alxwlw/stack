import { expect, test } from 'bun:test';

import { type CheckPorts, checkRepo, RULE_GROUP_MODULES } from './check.ts';
import type { FindingCode } from './findings.ts';
import type { RuleGroupModule } from './rule-group.ts';
import { RULE_GROUPS, type RuleGroup } from './rule-settings.ts';
import {
	fakeGuardrailRunner,
	fakePeersReader,
	fakeRepoRulesReader,
	repoDir,
	testCanon,
} from './testkit.ts';

interface Sample {
	/** The repository files without which the group does not reach the port. */
	files: Record<string, string>;
	/** The ports with the group's single port and a counter of its calls. */
	ports: () => { ports: CheckPorts; calls: () => number };
	/** The code of the finding the group gives on this sample. */
	code: FindingCode;
}

// Record<RuleGroup, …>: a group name without a sample does not compile.
const SAMPLES: Record<RuleGroup, Sample> = {
	peers: {
		files: { 'pnpm-lock.yaml': 'lockfileVersion: x\n' },
		ports: () => {
			const port = fakePeersReader({ error: 'boom' });
			return { ports: { peers: port.read }, calls: () => port.calls.length };
		},
		code: 'peers-unavailable',
	},
	'repo-rules': {
		files: {},
		ports: () => {
			const port = fakeRepoRulesReader({ code: 2, out: '', err: 'repo-rules: boom' });
			return { ports: { 'repo-rules': port.read }, calls: () => port.calls.length };
		},
		code: 'repo-rules-unavailable',
	},
	guardrails: {
		files: {},
		ports: () => {
			const runner = fakeGuardrailRunner({
				'git ls-files -z': { code: 128, out: '', err: 'fatal: not a git repository\n' },
			});
			return { ports: { guardrails: runner.run }, calls: () => runner.calls.length };
		},
		code: 'guardrails-unavailable',
	},
};

test.each(RULE_GROUPS)(
	"%s: enabled: the group's finding came through checkRepo, the port was called",
	(group) => {
		const sample = SAMPLES[group];
		const { ports, calls } = sample.ports();
		const report = checkRepo(repoDir(sample.files), testCanon({ rules: [group] }), [], {
			ports,
			env: {},
		});
		expect(report.findings.map((f) => f.code)).toContain(sample.code);
		expect(calls()).toBeGreaterThan(0);
	},
);

test.each(RULE_GROUPS)(
	'%s: disabled: the port is not called, there are no findings of the group',
	(group) => {
		const sample = SAMPLES[group];
		const { ports, calls } = sample.ports();
		const report = checkRepo(repoDir(sample.files), testCanon(), [], { ports, env: {} });
		expect(report.findings.map((f) => f.code)).not.toContain(sample.code);
		expect(calls()).toBe(0);
	},
);

// The check is in the `@ts-expect-error` lines, and `tsc --build` runs it: neither `Record<RuleGroup, …>` table
// compiles without `guardrails`. At run time the test only lists what is left of both tables.
test('a group name without a sample and without an entry in the table does not compile', () => {
	const { guardrails: _sample, ...twoSamples } = SAMPLES;
	// @ts-expect-error — the samples lack guardrails
	const samples: Record<RuleGroup, Sample> = twoSamples;
	const { guardrails: _module, ...twoModules } = RULE_GROUP_MODULES;
	// @ts-expect-error — the table lacks guardrails
	const modules: Record<RuleGroup, RuleGroupModule<never>> = twoModules;
	expect([Object.keys(samples), Object.keys(modules)]).toStrictEqual([
		['peers', 'repo-rules'],
		['peers', 'repo-rules'],
	]);
});
