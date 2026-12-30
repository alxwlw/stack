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
