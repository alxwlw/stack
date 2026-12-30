// The contract with the owner's canon in CI: its files call the workflows and actions of this repository. The job takes the canon
// at v1 and runs its call tests against the PR commit; a broken contract turns red here, not at consumers after v1 moves.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';

const ci = parseYaml(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
	on: Record<string, unknown>;
	jobs: Record<
		string,
		{ [key: string]: unknown; steps: { uses?: string; [key: string]: unknown }[] }
	>;
};

test('ci.yml runs on every pull request, without filters', () => {
	expect(Object.hasOwn(ci.on, 'pull_request')).toBe(true);
	expect(ci.on.pull_request).toBeNull();
});

// The whole job: the order of the checkouts (a checkout into the root empties the directory) and the absence of if and
// continue-on-error are the contract. The canon goes into the root, this commit into .product.
test('the canon-contract job: canon at v1 in the root, this commit in .product, the canon call tests', () => {
	// The bot moves the checkout version: it is compared with the ci job, not written here as a number.
	const checkout = ci.jobs.ci?.steps.find((s) => s.uses?.startsWith('actions/checkout@'))?.uses;
	expect(checkout).toBeDefined();
	// One file per step: the names are filters, and with two of them a missing file is silently not run.
	const call = (file: string) => ({
		run: `bun test tests/${file}`,
		env: { STACK_PRODUCT_DIR: '${{ github.workspace }}/.product' },
	});
	expect(ci.jobs['canon-contract']).toStrictEqual({
		'runs-on': "${{ vars.RUNNER_LABEL || 'ubuntu-latest' }}",
		'timeout-minutes': 15,
		steps: [
			{
				uses: checkout,
				with: { repository: 'alxwlw/canon', ref: 'v1', 'persist-credentials': false },
			},
			{ uses: checkout, with: { path: '.product', 'persist-credentials': false } },
			{ uses: './.product/.github/actions/setup' },
			call('product-calls.test.ts'),
			call('product-history.test.ts'),
		],
	});
});

// The protection of the repository: docs/release.md holds the JSON of its rulesets. A required check that no job reports
// stays pending and blocks every merge, so the list follows the workflows.
interface Ruleset {
	name: string;
	target: string;
	conditions: { ref_name: { include: string[]; exclude: string[] } };
	rules: {
		type: string;
		parameters?: { required_status_checks?: { context: string }[]; [key: string]: unknown };
	}[];
}

const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

function rulesets(): [Ruleset | undefined, Ruleset | undefined] {
	const section = read('docs/release.md').split('\n## Repository settings\n')[1]?.split('\n## ')[0];
	const [branch, tags, ...rest] = [...(section ?? '').matchAll(/^```json\n([\s\S]*?)^```$/gm)].map(
		(match) => JSON.parse(match[1] ?? '') as Ruleset,
	);
	expect(rest).toStrictEqual([]);
	return [branch, tags];
}

test('the ruleset of main: a pull request without approvals, the checks of every PR, no bypass', () => {
	const site = parseYaml(read('.github/workflows/site-docs.yml')) as {
		jobs: { check: { uses: string; if: string } };
	};
	// `check / build`: the caller job `check` and the job `build` of the workflow of the site.
	expect(site.jobs.check.uses).toContain('/.github/workflows/docs-check.yml@');
	expect(site.jobs.check.if).toBe("github.event_name == 'pull_request'");
	// A condition, a matrix or a name of its own changes or drops the context a job reports.
	for (const job of Object.values(ci.jobs)) {
		expect(Object.keys(job).filter((k) => ['if', 'name', 'strategy'].includes(k))).toStrictEqual(
			[],
		);
	}

	const [branch] = rulesets();
	const checks = branch?.rules.find((rule) => rule.type === 'required_status_checks');
	const contexts = checks?.parameters?.required_status_checks ?? [];
	expect(contexts.map((c) => c.context).toSorted()).toStrictEqual(
		[...Object.keys(ci.jobs), 'check / build'].toSorted(),
	);
	expect(branch).toStrictEqual({
		name: 'main',
		target: 'branch',
		enforcement: 'active',
		conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
		rules: [
			{ type: 'deletion' },
			{ type: 'non_fast_forward' },
			{
				type: 'pull_request',
				parameters: {
					required_approving_review_count: 0,
					dismiss_stale_reviews_on_push: false,
					require_code_owner_review: false,
					require_last_push_approval: false,
					required_review_thread_resolution: false,
				},
			},
			{
				type: 'required_status_checks',
				parameters: {
					strict_required_status_checks_policy: false,
					required_status_checks: contexts,
				},
			},
		],
	} as Ruleset);
});

test('the ruleset of version tags: no move and no deletion, v1 stays free to move', () => {
	const [, tags] = rulesets();
	expect(tags).toStrictEqual({
		name: 'version tags',
		target: 'tag',
		enforcement: 'active',
		conditions: { ref_name: { include: ['refs/tags/v*.*.*'], exclude: [] } },
		rules: [{ type: 'update' }, { type: 'deletion' }],
	} as Ruleset);
	const covered = (tag: string) =>
		(tags?.conditions.ref_name.include ?? []).some((pattern) =>
			new Bun.Glob(pattern).match(`refs/tags/${tag}`),
		);
	expect([covered('v1.30.0'), covered('v1'), covered('v2')]).toStrictEqual([true, false, false]);
});

test('CONTRIBUTING.md names every gate of the ci job', () => {
	const gates = (ci.jobs.ci?.steps ?? []).flatMap((s) =>
		typeof s.run === 'string' && s.name === undefined ? [s.run] : [],
	);
	expect(gates).toHaveLength(5);
	const contributing = read('CONTRIBUTING.md').split('\n');
	expect(gates.filter((gate) => !contributing.includes(gate))).toStrictEqual([]);
});
