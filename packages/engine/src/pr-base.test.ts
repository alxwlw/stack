import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { type PrBase, prBase } from './pr-base.ts';

const PR_ENV = {
	GITHUB_ACTIONS: 'true',
	GITHUB_EVENT_NAME: 'pull_request',
	GITHUB_BASE_REF: 'main',
};

describe('prBase', () => {
	const rows: [string, string | undefined, NodeJS.ProcessEnv, PrBase][] = [
		['an explicit --base', 'origin/dev', {}, { base: 'origin/dev' }],
		[
			'an explicit --base on a push in Actions',
			'main',
			{ GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push' },
			{ base: 'main' },
		],
		[
			'a push in Actions',
			undefined,
			{ GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push' },
			{ skipped: 'not a pull request' },
		],
		[
			'Actions without an event',
			undefined,
			{ GITHUB_ACTIONS: 'true' },
			{ skipped: 'not a pull request' },
		],
		['pull_request', undefined, PR_ENV, { base: 'origin/main' }],
		['an empty --base in a PR environment', '', PR_ENV, { base: 'origin/main' }],
		[
			'pull_request_target',
			undefined,
			{ ...PR_ENV, GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_BASE_REF: 'dev' },
			{ base: 'origin/dev' },
		],
		[
			'a PR without GITHUB_BASE_REF',
			undefined,
			{ ...PR_ENV, GITHUB_BASE_REF: '' },
			{ unavailable: 'GITHUB_BASE_REF is empty in a pull_request job' },
		],
		[
			'a PR without the base variable',
			undefined,
			{ GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request' },
			{ unavailable: 'GITHUB_BASE_REF is empty in a pull_request job' },
		],
		[
			'outside Actions without --base',
			undefined,
			{},
			{ skipped: 'no --base outside GitHub Actions' },
		],
		[
			'GITHUB_ACTIONS is not true',
			undefined,
			{ GITHUB_ACTIONS: '1', GITHUB_EVENT_NAME: 'pull_request' },
			{ skipped: 'no --base outside GitHub Actions' },
		],
	];
	test.each(rows)('%s', (_name, base, env, expected) => {
		expect(prBase(base, env)).toStrictEqual(expected);
	});
});

test('one place outside tests computes the PR base: checkRepo', () => {
	const callers = [...new Bun.Glob('*.{ts,mjs}').scanSync(import.meta.dir)]
		.filter((f) => !f.endsWith('.test.ts') && !f.startsWith('testkit') && f !== 'pr-base.ts')
		.filter((f) => readFileSync(join(import.meta.dir, f), 'utf8').includes('prBase('));
	expect(callers).toStrictEqual(['check.ts']);
});

test('one place outside tests reads the PR environment: pr-base.ts', () => {
	const readers = [...new Bun.Glob('*.{ts,mjs}').scanSync(import.meta.dir)]
		.filter((f) => !f.endsWith('.test.ts') && !f.startsWith('testkit') && f !== 'pr-base.ts')
		.filter((f) =>
			/GITHUB_BASE_REF|GITHUB_EVENT_NAME/.test(readFileSync(join(import.meta.dir, f), 'utf8')),
		);
	expect(readers).toStrictEqual([]);
});
