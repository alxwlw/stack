import { expect, test } from 'bun:test';

import type { Finding } from './findings.ts';
import type { RepoRulesOutcome } from './repo-rules.ts';
import { checkRepoRules, repoRulesGroup, repoRulesNotes } from './repo-rules-rule.ts';
import { fakeRepoRulesReader, groupContext, repoRulesRun, testCanon, testRepo } from './testkit.ts';
import { ACME_SETTINGS } from './testkit-sources.ts';

const EMPTY = { violations: [], stale: [], notes: [] };
const HINT =
	'repo-rules diff: intended? add a commit trailer "Tests-Removed: <reason>" in the range';

test('checkRepoRules: violations and stale records of check, then a violation of diff', () => {
	const outcome: RepoRulesOutcome = {
		check: {
			violations: [{ rule: 'max-lines', path: 'src/a.ts', line: 801, message: '812 lines' }],
			stale: [{ rule: 'suppression-reason', path: 'src/b.ts', baseline: 2, actual: 1 }],
			notes: [],
		},
		diff: {
			violations: [
				{ rule: 'removed-assertions', path: 'a.test.ts', line: 0, message: '-2 / +0 assertions' },
			],
			stale: [],
			notes: [],
		},
	};
	expect(checkRepoRules(outcome, 'stack')).toStrictEqual([
		{ code: 'repo-rules-violation', target: 'src/a.ts:801', message: 'max-lines: 812 lines' },
		{
			code: 'stale-repo-rules-baseline',
			target: 'src/b.ts',
			message: 'suppression-reason: recorded 2, now 1; lower it with: stack repo-rules baseline',
		},
		{
			code: 'repo-rules-violation',
			target: 'a.test.ts',
			message: 'removed-assertions: -2 / +0 assertions',
		},
	]);
});

test('checkRepoRules: both parts unavailable give two findings with different targets', () => {
	expect(
		checkRepoRules({ check: { unavailable: 'x' }, diff: { unavailable: 'y' } }, 'stack'),
	).toStrictEqual([
		{ code: 'repo-rules-unavailable', target: 'repo-rules check', message: 'x' },
		{ code: 'repo-rules-unavailable', target: 'repo-rules diff', message: 'y' },
	]);
});

test('checkRepoRules: a clean check and a skipped diff give no findings', () => {
	expect(checkRepoRules({ check: EMPTY, diff: { skipped: 's' } }, 'stack')).toStrictEqual([]);
});

test('repoRulesNotes: the reason for skipping diff is in brackets after skipped', () => {
	const clean = { violations: [], stale: [], notes: [] };
	expect(repoRulesNotes({ check: clean, diff: { skipped: 'not a pull request' } })).toStrictEqual([
		'repo-rules diff: skipped (not a pull request)',
	]);
	expect(
		repoRulesNotes({ check: clean, diff: { skipped: 'no --base outside GitHub Actions' } }),
	).toStrictEqual(['repo-rules diff: skipped (no --base outside GitHub Actions)']);
});

test('checkRepoRules: an unavailable PR base is a finding at diff with the reason of the base', () => {
	const clean = { violations: [], stale: [], notes: [] };
	const reason = 'GITHUB_BASE_REF is empty in a pull_request job';
	expect(checkRepoRules({ check: clean, diff: { unavailable: reason } }, 'stack')).toStrictEqual([
		{ code: 'repo-rules-unavailable', target: 'repo-rules diff', message: reason },
	]);
});

test('repoRulesNotes: the diff notes and the trailer hint appear only on violations', () => {
	const violation = { rule: 'removed-assertions', path: 'a.test.ts', line: 0, message: 'm' };
	expect(
		repoRulesNotes({ check: EMPTY, diff: { violations: [violation], stale: [], notes: ['n1'] } }),
	).toStrictEqual(['repo-rules diff: n1', HINT]);
	expect(
		repoRulesNotes({ check: EMPTY, diff: { ...EMPTY, notes: ['Tests-Removed: moved'] } }),
	).toStrictEqual(['repo-rules diff: Tests-Removed: moved']);
});

test('repoRulesNotes: the check notes get a prefix', () => {
	expect(
		repoRulesNotes({ check: { ...EMPTY, notes: ['c1'] }, diff: { unavailable: 'y' } }),
	).toStrictEqual(['repo-rules check: c1']);
});

test('repoRulesNotes: empty when the parts are unavailable', () => {
	expect(repoRulesNotes({ check: { unavailable: 'x' }, diff: { unavailable: 'y' } })).toStrictEqual(
		[],
	);
});

const RR_EMPTY = repoRulesRun(0, EMPTY);
const RR_LONG = repoRulesRun(1, {
	violations: [{ rule: 'max-lines', path: 'src/a.ts', line: 801, message: '812 lines' }],
	stale: [],
	notes: [],
});
const RR_REMOVED = repoRulesRun(1, {
	violations: [
		{ rule: 'removed-assertions', path: 'a.test.ts', line: 0, message: '-1 / +0 assertions' },
	],
	stale: [],
	notes: [],
});
const LONG: Finding = {
	code: 'repo-rules-violation',
	target: 'src/a.ts:801',
	message: 'max-lines: 812 lines',
};
const REMOVED: Finding = {
	code: 'repo-rules-violation',
	target: 'a.test.ts',
	message: 'removed-assertions: -1 / +0 assertions',
};

test('repoRulesGroup: with a base, check and diff go through the port with the context environment', () => {
	const port = fakeRepoRulesReader(RR_EMPTY, RR_REMOVED);
	const env = { X: '1' };
	const ctx = groupContext(testRepo(testCanon()), { env, prBase: { base: 'origin/main' } });
	expect(repoRulesGroup(ctx, port.read)).toStrictEqual({ findings: [REMOVED], notes: [HINT] });
	expect(port.calls).toStrictEqual([
		{ argv: ['-C', '/r', 'check', '--json'], env },
		{ argv: ['-C', '/r', 'diff', '--json', '--base', 'origin/main'], env },
	]);
});

test('repoRulesGroup: the base is skipped: one call, the check findings and a note on the skip', () => {
	const port = fakeRepoRulesReader(RR_LONG);
	expect(repoRulesGroup(groupContext(testRepo(testCanon())), port.read)).toStrictEqual({
		findings: [LONG],
		notes: ['repo-rules diff: skipped (no --base outside GitHub Actions)'],
	});
	expect(port.calls).toHaveLength(1);
});

// The second named difference of the output: repo-rules does not start outside a PR, check fails:
// the finding is at check, and the note on the skipped diff names the reason of the base.
test('repoRulesGroup: outside a pull request check is unavailable: a finding and a note with the skip reason', () => {
	const port = fakeRepoRulesReader({ code: 2, out: '', err: 'repo-rules: boom' });
	const ctx = groupContext(testRepo(testCanon()), { prBase: { skipped: 'not a pull request' } });
	expect(repoRulesGroup(ctx, port.read)).toStrictEqual({
		findings: [{ code: 'repo-rules-unavailable', target: 'repo-rules check', message: 'boom' }],
		notes: ['repo-rules diff: skipped (not a pull request)'],
	});
	expect(port.calls).toHaveLength(1);
});

const STALE = [{ rule: 'suppression-reason', path: 'src/b.ts', baseline: 2, actual: 1 }];
const STALE_ONLY: RepoRulesOutcome = {
	check: { violations: [], stale: STALE, notes: [] },
	diff: { skipped: 's' },
};

test("checkRepoRules and repoRulesGroup: the command in the stale hint is the parameter and the context canon's settings", () => {
	expect(checkRepoRules(STALE_ONLY, 'acme').at(-1)?.message).toEndWith(
		'lower it with: acme repo-rules baseline',
	);
	const port = fakeRepoRulesReader(repoRulesRun(0, { violations: [], stale: STALE, notes: [] }));
	const acme = groupContext(testRepo(testCanon()), {
		canon: testCanon({ settings: ACME_SETTINGS }),
	});
	expect(repoRulesGroup(acme, port.read).findings.at(-1)?.message).toEndWith(
		'lower it with: acme repo-rules baseline',
	);
});
