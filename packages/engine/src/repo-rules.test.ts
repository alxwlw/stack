import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, expect, test } from 'bun:test';

import type { PrBase } from './pr-base.ts';
import {
	readRepoRules,
	type RepoRulesDropFixed,
	repoRulesDropFixed,
	repoRulesDropFixedCall,
	type RepoRulesOutcome,
	repoRulesPart,
	type RepoRulesRun,
} from './repo-rules.ts';
import { inProcessRepoRules } from './repo-rules-port.ts';
import { fakeRepoRulesReader, git, gitRepo, isolateGitConfig, repoDir } from './testkit.ts';

const V = { rule: 'max-lines', path: 'src/a.ts', line: 801, message: '812 lines' };
const S = { rule: 'suppression-reason', path: 'src/b.ts', baseline: 2, actual: 1 };
const SHAPE_V = 'output has an unexpected shape: violations';
const SHAPE_S = 'output has an unexpected shape: stale';
const SHAPE_N = 'output has an unexpected shape: notes';
const json = (o: unknown) => JSON.stringify(o, null, 2);
const ok = (code: number, o: unknown): RepoRulesRun => ({ code, out: json(o), err: '' });

test('repoRulesPart: code 1 with a violation and a stale record is a report, extra fields are dropped', () => {
	const run = ok(1, { violations: [{ ...V, extra: 1 }], stale: [S], notes: ['n'], more: true });
	expect(repoRulesPart(run)).toStrictEqual({ violations: [V], stale: [S], notes: ['n'] });
});

test('repoRulesPart: code 1 with only a stale record is a report, not unavailable', () => {
	expect(repoRulesPart(ok(1, { violations: [], stale: [S], notes: [] }))).toStrictEqual({
		violations: [],
		stale: [S],
		notes: [],
	});
});

test('repoRulesPart: code 0 with empty lists is an empty report', () => {
	expect(repoRulesPart(ok(0, { violations: [], stale: [], notes: [] }))).toStrictEqual({
		violations: [],
		stale: [],
		notes: [],
	});
});

test.each<[string, RepoRulesRun, string]>([
	[
		'code 1 without violations',
		ok(1, { violations: [], stale: [], notes: [] }),
		'exited with 1 and reported nothing',
	],
	['not JSON', { code: 0, out: 'Usage: repo-rules', err: '' }, 'output is not JSON'],
	['empty output', { code: 0, out: '', err: '' }, 'output is not JSON'],
	['an array instead of an object', ok(0, []), 'output has an unexpected shape: not an object'],
	['no violations', ok(0, { stale: [], notes: [] }), 'output has an unexpected shape: violations'],
	[
		'line is a string',
		ok(1, { violations: [{ ...V, line: '801' }], stale: [], notes: [] }),
		'output has an unexpected shape: violations',
	],
	[
		'stale without actual',
		ok(1, { violations: [], stale: [{ rule: 'r', path: 'p', baseline: 1 }], notes: [] }),
		'output has an unexpected shape: stale',
	],
	[
		'notes are not strings',
		ok(0, { violations: [], stale: [], notes: [1] }),
		'output has an unexpected shape: notes',
	],
	[
		'code 2 with an error line',
		{ code: 2, out: '', err: 'repo-rules: git merge-base failed: fatal: bad ref\nhint: x' },
		'git merge-base failed: fatal: bad ref',
	],
	[
		'code 2, the first line is empty',
		{ code: 2, out: '', err: '\nrepo-rules: internal error: boom' },
		'internal error: boom',
	],
	['violations is an object', ok(0, { violations: {}, stale: [], notes: [] }), SHAPE_V],
	['stale is an object', ok(0, { violations: [], stale: {}, notes: [] }), SHAPE_S],
	['notes is an object', ok(0, { violations: [], stale: [], notes: {} }), SHAPE_N],
	[
		'an element of violations is a string',
		ok(0, { violations: ['x'], stale: [], notes: [] }),
		SHAPE_V,
	],
	[
		'an element of violations is null',
		ok(0, { violations: [null], stale: [], notes: [] }),
		SHAPE_V,
	],
	[
		'an element of violations is an array',
		ok(0, { violations: [[]], stale: [], notes: [] }),
		SHAPE_V,
	],
	[
		'the rule of a violation is a number',
		ok(0, { violations: [{ ...V, rule: 1 }], stale: [], notes: [] }),
		SHAPE_V,
	],
	[
		'the path of a violation is a number',
		ok(0, { violations: [{ ...V, path: 1 }], stale: [], notes: [] }),
		SHAPE_V,
	],
	[
		'the message of a violation is a number',
		ok(0, { violations: [{ ...V, message: 1 }], stale: [], notes: [] }),
		SHAPE_V,
	],
	['an element of stale is null', ok(0, { violations: [], stale: [null], notes: [] }), SHAPE_S],
	[
		'the rule of a record is a number',
		ok(0, { violations: [], stale: [{ ...S, rule: 1 }], notes: [] }),
		SHAPE_S,
	],
	[
		'the path of a record is a number',
		ok(0, { violations: [], stale: [{ ...S, path: 1 }], notes: [] }),
		SHAPE_S,
	],
	[
		'the baseline of a record is a string',
		ok(0, { violations: [], stale: [{ ...S, baseline: '2' }], notes: [] }),
		SHAPE_S,
	],
	[
		'the actual of a record is a string',
		ok(0, { violations: [], stale: [{ ...S, actual: '1' }], notes: [] }),
		SHAPE_S,
	],
	['code 2 without text', { code: 2, out: '', err: '' }, 'exited with 2'],
	[
		'code 3 with JSON in out',
		{ code: 3, out: json({ violations: [], stale: [], notes: [] }), err: '' },
		'exited with 3',
	],
])('repoRulesPart: %s — unavailable', (_name, run, message) => {
	expect(repoRulesPart(run)).toStrictEqual({ unavailable: message });
});

const EMPTY = { violations: [], stale: [], notes: [] };

const CHECK = ['-C', '/r', 'check', '--json'];
const NO_REF = 'GITHUB_BASE_REF is empty in a pull_request job';
test.each<[string, PrBase, string[][], RepoRulesOutcome['diff']]>([
	[
		'there is a base',
		{ base: 'origin/main' },
		[CHECK, ['-C', '/r', 'diff', '--json', '--base', 'origin/main']],
		EMPTY,
	],
	['outside a PR', { skipped: 'not a pull request' }, [CHECK], { skipped: 'not a pull request' }],
	[
		'without --base outside Actions',
		{ skipped: 'no --base outside GitHub Actions' },
		[CHECK],
		{ skipped: 'no --base outside GitHub Actions' },
	],
	['the base is unavailable', { unavailable: NO_REF }, [CHECK], { unavailable: NO_REF }],
])('readRepoRules: %s', (_name, pr, argv, diff) => {
	const r = fakeRepoRulesReader(ok(0, EMPTY), ok(0, EMPTY));
	const env = { X: '1' };
	expect(readRepoRules('/r', r.read, env, pr)).toStrictEqual({ check: EMPTY, diff });
	expect(r.calls.map((c) => c.argv)).toStrictEqual(argv);
	expect(r.calls.every((c) => c.env === env)).toBe(true);
});

test('readRepoRules: a diff failure does not touch the check report', () => {
	const r = fakeRepoRulesReader(ok(1, { ...EMPTY, violations: [V] }), {
		code: 2,
		out: '',
		err: 'repo-rules: boom',
	});
	expect(readRepoRules('/r', r.read, {}, { base: 'origin/main' })).toStrictEqual({
		check: { ...EMPTY, violations: [V] },
		diff: { unavailable: 'boom' },
	});
});

test('readRepoRules: a check failure does not cancel diff', () => {
	const r = fakeRepoRulesReader({ code: 2, out: '', err: 'repo-rules: boom' }, ok(0, EMPTY));
	expect(readRepoRules('/r', r.read, {}, { base: 'origin/main' })).toStrictEqual({
		check: { unavailable: 'boom' },
		diff: EMPTY,
	});
});

let restore: () => void;
beforeAll(() => {
	restore = isolateGitConfig();
});
afterAll(() => restore());

test('real repo-rules: check --json reads as a report', () => {
	const { dir } = gitRepo({ 'a.test.ts': "test.only('x', () => {});\n" });
	expect(repoRulesPart(inProcessRepoRules(['-C', dir, 'check', '--json'], {}))).toMatchObject({
		violations: [{ rule: 'focused-skipped-tests', path: 'a.test.ts', line: 1 }],
		stale: [],
	});
});

test('real repo-rules: diff --json with a base reads as a report', () => {
	const { dir } = gitRepo({ 'a.test.ts': 'expect(1).toBe(1);\nexpect(1).toBe(1);\n' });
	writeFileSync(join(dir, 'a.test.ts'), 'expect(1).toBe(1);\n');
	git(dir, 'commit', '-am', 'drop');
	expect(
		repoRulesPart(inProcessRepoRules(['-C', dir, 'diff', '--json', '--base', 'origin/main'], {})),
	).toMatchObject({
		violations: [{ rule: 'removed-assertions', path: 'a.test.ts', line: 0 }],
	});
});

test('real repo-rules: a directory outside git is unavailable without the prefix', () => {
	const part = repoRulesPart(inProcessRepoRules(['-C', repoDir({}), 'check', '--json'], {}));
	expect(part).toHaveProperty('unavailable');
	expect((part as { unavailable: string }).unavailable.startsWith('git rev-parse failed')).toBe(
		true,
	);
});

test('repoRulesDropFixedCall: the root and the mode', () => {
	expect(repoRulesDropFixedCall('/r')).toStrictEqual(['-C', '/r', 'baseline', '--drop-fixed']);
});

const LOWERED = 'repo-rules baseline: lowered 2 entr(ies) in .repo-rules-baseline.json';
test.each<[string, RepoRulesRun, RepoRulesDropFixed]>([
	['code 0 with a line', { code: 0, out: LOWERED, err: '' }, { out: [LOWERED], err: [] }],
	['code 0 without output', { code: 0, out: '', err: '' }, { out: [], err: [] }],
	[
		'code 0: empty lines are dropped, err is not read',
		{ code: 0, out: 'a\n\nb\n', err: 'x' },
		{ out: ['a', 'b'], err: [] },
	],
	[
		'code 2: the first non-empty line of err without the prefix',
		{ code: 2, out: 'x', err: '\nrepo-rules: boom\nsecond' },
		{ out: [], err: ['boom'] },
	],
	[
		'code 2: a line without the prefix',
		{ code: 2, out: '', err: 'plain' },
		{ out: [], err: ['plain'] },
	],
	['code 2 with an empty err', { code: 2, out: '', err: '' }, { out: [], err: ['exited with 2'] }],
	['code 1 is a failure too', { code: 1, out: 'x', err: '' }, { out: [], err: ['exited with 1'] }],
])('repoRulesDropFixed: %s', (_name, run, want) => {
	expect(repoRulesDropFixed(run)).toStrictEqual(want);
});
