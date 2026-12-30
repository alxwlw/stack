import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import {
	git,
	gitRepo,
	isolateGitConfig,
	shallowPrCheckout,
} from '../packages/engine/src/testkit.ts';
import { historyStep } from './testkit-history.ts';

// The history step of check.yml on a PR checkout: both groups that need history get it fetched.
describe('check.yml: PR history for the guardrails and repo-rules groups', () => {
	let restore: () => void;
	const made: string[] = [];
	beforeAll(() => {
		restore = isolateGitConfig();
	});
	afterAll(() => {
		restore();
		for (const d of made) rmSync(d, { recursive: true, force: true });
	});

	const cfg = (withList: string[]): string =>
		`{ "with": [${withList.map((g) => `"${g}"`).join(', ')}] }\n`;

	// An origin with a PR: feature is one commit off main, main has moved on, the merge commit is in refs/pull/1/merge.
	function prOrigin(withList: string[], files: Record<string, string> = {}): string {
		const { dir, remote } = gitRepo({
			'.stack.jsonc': cfg(withList),
			'a.txt': 'a\n',
			...files,
		});
		git(dir, 'checkout', '-b', 'feature');
		git(dir, 'commit', '--allow-empty', '-m', 'pr commit');
		git(dir, 'checkout', 'main');
		git(dir, 'commit', '--allow-empty', '-m', 'main moves on');
		git(dir, 'push', 'origin', 'main');
		git(dir, 'checkout', '--detach', 'main');
		git(dir, 'merge', '--no-ff', 'feature', '-m', 'merge pr');
		git(dir, 'push', 'origin', 'HEAD:refs/pull/1/merge');
		git(remote, 'config', 'uploadpack.allowFilter', 'true');
		made.push(dir, remote);
		return remote;
	}

	function shallow(withList: string[]): string {
		const work = shallowPrCheckout(prOrigin(withList));
		made.push(work);
		return work;
	}

	const probe = (cwd: string, ...args: string[]): string => git(cwd, ...args).trim();
	const mergeBase = (cwd: string): number => {
		try {
			git(cwd, 'merge-base', 'origin/main', 'HEAD');
			return 0;
		} catch {
			return 1;
		}
	};

	for (const withList of [['guardrails'], ['guardrails', 'repo-rules']]) {
		test(`with ${JSON.stringify(withList)}: a shallow checkout is deepened to a full one with origin/main`, () => {
			const work = shallow(withList);
			expect(probe(work, 'rev-parse', '--is-shallow-repository')).toBe('true');
			expect(historyStep(work).code).toBe(0);
			expect(probe(work, 'rev-parse', '--is-shallow-repository')).toBe('false');
			expect(probe(work, 'rev-parse', '--verify', 'origin/main')).toMatch(/^[0-9a-f]{40}$/);
			expect(mergeBase(work)).toBe(0);
		});
	}

	test('with []: the clone stays shallow, there is no origin/main', () => {
		const work = shallow([]);
		expect(historyStep(work).code).toBe(0);
		expect(probe(work, 'rev-parse', '--is-shallow-repository')).toBe('true');
		expect(() => git(work, 'rev-parse', '--verify', '-q', 'origin/main')).toThrow();
	});

	// The config input names the canon's file: it is read instead of .stack.jsonc.
	test.each([
		['a group only in .acme.jsonc', '.acme.jsonc', [], ['guardrails'], 'false'],
		['a group only in .stack.jsonc', '.acme.jsonc', ['guardrails'], [], 'true'],
		['a file name with a space', '.acme x.jsonc', [], ['guardrails'], 'false'],
	])('canon config: %s (%s) — shallow checkout', (_name, config, stack, acme, shallowAfter) => {
		const work = shallowPrCheckout(prOrigin(stack, { [config]: cfg(acme) }));
		made.push(work);
		expect(historyStep(work, 'main', config).code).toBe(0);
		expect(probe(work, 'rev-parse', '--is-shallow-repository')).toBe(shallowAfter);
	});

	test('check.yml: history takes CONFIG from the config input', () => {
		const wf = parseYaml(
			readFileSync(join(import.meta.dir, '../.github/workflows/check.yml'), 'utf8'),
		) as { jobs: Record<string, { steps: { id?: string; env?: Record<string, string> }[] }> };
		const step = Object.values(wf.jobs)
			.flatMap((j) => j.steps)
			.find((s) => s.id === 'history');
		expect(step?.env).toStrictEqual({ CONFIG: '${{ inputs.config }}' });
	});

	test('a full clone with guardrails: --unshallow is not called, no refs are added', () => {
		const remote = prOrigin(['guardrails']);
		const work = mkdtempSync(join(tmpdir(), 'stack-full-'));
		made.push(work);
		git(work, 'clone', `file://${remote}`, '.');
		git(work, 'fetch', 'origin', '+refs/pull/1/merge:refs/remotes/pull/1/merge');
		git(work, 'checkout', '--force', 'refs/remotes/pull/1/merge');
		const refs = probe(work, 'for-each-ref');
		const s = historyStep(work);
		expect(s.code).toBe(0);
		expect(s.err).toBe('');
		expect(probe(work, 'rev-parse', '--is-shallow-repository')).toBe('false');
		expect(probe(work, 'for-each-ref')).toBe(refs);
	});

	test('control: the same shallow checkout without the step finds no merge-base', () => {
		const work = shallow(['guardrails']);
		expect(mergeBase(work)).not.toBe(0);
	});
});
