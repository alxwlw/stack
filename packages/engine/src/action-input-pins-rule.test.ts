import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { checkActionInputPins, planActionInputPins } from './action-input-pins-rule.ts';
import { checkRepo, syncRepo } from './check.ts';
import { repoDir, testCanon, testRepo } from './testkit.ts';
import { TEST_SETTINGS } from './testkit-sources.ts';

const FOUNDRY = {
	tool: 'foundry',
	action: 'foundry-rs/foundry-toolchain',
	input: 'version',
	prefix: 'v',
	version: '1.10.1',
} as const;
const SETUP = {
	tool: 'setup',
	action: 'owner/setup-tool',
	input: 'tool-version',
	prefix: '',
	version: '2.0.0',
} as const;
const CI = '.github/workflows/ci.yml';

const canonWith = (pins: readonly (typeof FOUNDRY | typeof SETUP)[], extra = {}) =>
	testCanon({
		pins: {},
		settings: { ...TEST_SETTINGS, rules: { 'action-input-pin': { pins }, ...extra } },
	});
const canon = canonWith([FOUNDRY, SETUP]);
const params = { pins: [FOUNDRY, SETUP] };

const TWO_DIVERGED = [
	'jobs:',
	'  a:',
	'    steps:',
	'      - uses: foundry-rs/foundry-toolchain@v1',
	'        with:',
	'          version: v1.10.0',
	'      - uses: owner/setup-tool@v1',
	'        with:',
	'          tool-version: 1.0.0',
	'',
].join('\n');

const steps = (...lines: string[]) => ['jobs:', '  a:', '    steps:', ...lines, ''].join('\n');
const FOUNDRY_STEP = ['      - uses: foundry-rs/foundry-toolchain@v1'];

test('one file with two diverged steps gives one plan finding with all the edits', () => {
	const repo = testRepo(canon, { [CI]: TWO_DIVERGED });
	const first = TWO_DIVERGED.indexOf('v1.10.0');
	const second = TWO_DIVERGED.indexOf('1.0.0');
	expect(planActionInputPins(repo, canon, params)).toStrictEqual([
		{
			code: 'action-input-pin',
			target: CI,
			file: CI,
			message:
				'foundry v1.10.0 instead of v1.10.1 (line 6), setup 1.0.0 instead of 2.0.0 (line 9): the "version" input of foundry-rs/foundry-toolchain follows the canon; the "tool-version" input of owner/setup-tool follows the canon',
			fix: `${CI}: foundry v1.10.0 → v1.10.1, setup 1.0.0 → 2.0.0`,
			change: {
				kind: 'splice',
				file: CI,
				edits: [
					{ start: first, end: first + 7, text: 'v1.10.1' },
					{ start: second, end: second + 5, text: '2.0.0' },
				],
			},
		},
	]);
	expect(checkActionInputPins(repo, canon, params)).toStrictEqual([]);
});

test('two entries of one replacement are named once in fix, the action tail once', () => {
	const text = steps(
		...FOUNDRY_STEP,
		'        with:',
		'          version: v1.10.0',
		...FOUNDRY_STEP,
		'        with:',
		'          version: v1.10.0',
	);
	const [drift] = planActionInputPins(testRepo(canon, { [CI]: text }), canon, params);
	expect(drift?.fix).toBe(`${CI}: foundry v1.10.0 → v1.10.1`);
	expect(drift?.message).toBe(
		'foundry v1.10.0 instead of v1.10.1 (line 6), foundry v1.10.0 instead of v1.10.1 (line 9): the "version" input of foundry-rs/foundry-toolchain follows the canon',
	);
});

test('an empty input entry is printed as "" in the message', () => {
	const text = steps(...FOUNDRY_STEP, '        with:', "          version: ''");
	const [drift] = planActionInputPins(testRepo(canon, { [CI]: text }), canon, params);
	expect(drift?.message).toBe(
		'foundry "" instead of v1.10.1 (line 6): the "version" input of foundry-rs/foundry-toolchain follows the canon',
	);
});

test('a step with stable and a step without the input give one plan finding and one report', () => {
	const text = steps(
		...FOUNDRY_STEP,
		'        with:',
		'          version: stable',
		...FOUNDRY_STEP,
		'        with:',
		'          cache: false',
	);
	const repo = testRepo(canon, { [CI]: text });
	const planned = planActionInputPins(repo, canon, params);
	expect(planned.map((d) => d.message)).toStrictEqual([
		'foundry stable instead of v1.10.1 (line 6): the "version" input of foundry-rs/foundry-toolchain follows the canon',
	]);
	expect(checkActionInputPins(repo, canon, params)).toStrictEqual([
		{
			code: 'action-input-pin',
			target: CI,
			file: CI,
			message:
				'foundry-rs/foundry-toolchain (line 7) has no "version" input, the canon sets v1.10.1: add it by hand',
		},
	]);
});

test('a plain value and an empty one under an anchor: the found value is in the text, the empty one as ""', () => {
	const text = steps(
		...FOUNDRY_STEP,
		'        with: &w',
		'          version: stable',
		'      - uses: owner/setup-tool@v1',
		'        with:',
		"          tool-version: &t ''",
	);
	const message = checkActionInputPins(testRepo(canon, { [CI]: text }), canon, params)[0]?.message;
	expect(message).toBe(
		'the "version" input of foundry-rs/foundry-toolchain (line 6) is stable under a YAML anchor that other places may read, the canon sets v1.10.1: set it by hand; the "tool-version" input of owner/setup-tool (line 9) is "" under a YAML anchor that other places may read, the canon sets 2.0.0: set it by hand',
	);
});

test('a value that cannot be replaced and a step without the input give one report finding, texts joined by "; "', () => {
	const text = steps(
		...FOUNDRY_STEP,
		'        with:',
		'          version: ${{ matrix.foundry }}',
		...FOUNDRY_STEP,
	);
	const found = checkActionInputPins(testRepo(canon, { [CI]: text }), canon, params);
	expect(found).toStrictEqual([
		{
			code: 'action-input-pin',
			target: CI,
			file: CI,
			message:
				'the "version" input of foundry-rs/foundry-toolchain (line 6) is not a plain value, the canon sets v1.10.1: set it by hand; foundry-rs/foundry-toolchain (line 7) has no "version" input, the canon sets v1.10.1: add it by hand',
		},
	]);
});

test('with empty canon pins the rule still works; a file the canon writes is not read', () => {
	const text = steps(...FOUNDRY_STEP, '        with:', '          version: v1.10.0');
	const empty = canonWith([FOUNDRY]);
	expect(empty.pins).toStrictEqual({});
	const repo = testRepo(empty, { [CI]: text });
	expect(planActionInputPins(repo, empty, { pins: [FOUNDRY] })).toHaveLength(1);
	const owned = { ...empty, files: [{ dest: CI, content: text }] };
	const other = testRepo(owned, { [CI]: text, '.github/workflows/own.yml': text });
	expect(planActionInputPins(other, owned, { pins: [FOUNDRY] }).map((d) => d.target)).toStrictEqual(
		['.github/workflows/own.yml'],
	);
});

test('a Dockerfile whose text parses as a workflow is not a finding: only workflows are read', () => {
	const docker = steps(...FOUNDRY_STEP, '        with:', '          version: v1.10.0');
	const repo = testRepo(canon, { Dockerfile: docker, 'apps/api/Dockerfile': docker });
	expect(planActionInputPins(repo, canon, params)).toStrictEqual([]);
	expect(checkActionInputPins(repo, canon, params)).toStrictEqual([]);
});

const TOGETHER = [
	'jobs:',
	'  a:',
	'    steps:',
	'      - uses: oven-sh/setup-bun@v2',
	'        with:',
	'          bun-version: 1.4.1 # ólder é',
	'      - uses: foundry-rs/foundry-toolchain@v1',
	'        with:',
	'          version: v1.10.0',
	'          cache: false',
	'',
].join('\n');

const both = () =>
	testCanon({
		pins: { node: '25.4.1', pnpm: '10.99.0', bun: '1.4.5' },
		settings: {
			...TEST_SETTINGS,
			rules: { 'toolchain-pin': {}, 'action-input-pin': { pins: [FOUNDRY] } },
		},
	});

test('sync: both rules are fixed in one file, other bytes are unchanged, a second check is clean', () => {
	const dir = repoDir({ [CI]: TOGETHER });
	const applied = syncRepo(dir, both(), []).applied.map((d) => d.code);
	expect(applied.toSorted()).toStrictEqual(['action-input-pin', 'toolchain-pin']);
	expect(readFileSync(join(dir, CI), 'utf8')).toBe(
		TOGETHER.replace('1.4.1', '1.4.5').replace('v1.10.0', 'v1.10.1'),
	);
	expect(checkRepo(dir, both(), []).findings).toStrictEqual([]);
});

test('sync leaves a file without the input alone, and check keeps the finding', () => {
	const text = steps(...FOUNDRY_STEP, '        with:', '          cache: false');
	const dir = repoDir({ [CI]: text });
	expect(syncRepo(dir, both(), []).applied).toStrictEqual([]);
	expect(readFileSync(join(dir, CI), 'utf8')).toBe(text);
	expect(checkRepo(dir, both(), []).findings.map((f) => [f.code, f.target])).toStrictEqual([
		['action-input-pin', CI],
	]);
});

test('an exception { file } holds both findings of the file', () => {
	const text = steps(
		...FOUNDRY_STEP,
		'        with:',
		'          version: v1.10.0',
		...FOUNDRY_STEP,
	);
	const dir = repoDir({ [CI]: text });
	const hold = [{ file: CI, reason: 'own toolchain' }];
	const { findings } = checkRepo(dir, both(), hold);
	expect(findings.map((f) => [f.code, f.suppressedBy?.reason])).toStrictEqual([
		['action-input-pin', 'own toolchain'],
		['action-input-pin', 'own toolchain'],
	]);
	const synced = syncRepo(dir, both(), hold);
	expect(synced.applied).toStrictEqual([]);
	expect(synced.held.map((d) => d.code)).toStrictEqual(['action-input-pin']);
	expect(readFileSync(join(dir, CI), 'utf8')).toBe(text);
});

test('a canon that does not enable the rule gives no findings of the rule', () => {
	const off = testCanon({ pins: {}, settings: { ...TEST_SETTINGS, rules: {} } });
	const dir = repoDir({ [CI]: TWO_DIVERGED });
	expect(checkRepo(dir, off, []).findings).toStrictEqual([]);
});

test('files are ordered by path, not by their order in the snapshot', () => {
	const text = steps(...FOUNDRY_STEP, '        with:', '          version: v1.10.0');
	const repo = testRepo(canon, {
		'.github/workflows/c.yml': text,
		'.github/workflows/a.yml': text,
		'.github/workflows/b.yml': text,
	});
	expect(planActionInputPins(repo, canon, params).map((d) => d.target)).toStrictEqual([
		'.github/workflows/a.yml',
		'.github/workflows/b.yml',
		'.github/workflows/c.yml',
	]);
});

test('both rules, one literal under an anchor: sync does not fail, the foundry step stays a report finding', () => {
	const text = [
		'jobs:',
		'  a:',
		'    steps:',
		'      - uses: oven-sh/setup-bun@v2',
		'        with:',
		'          bun-version: &v 1.4.1',
		'      - uses: foundry-rs/foundry-toolchain@v1',
		'        with:',
		'          version: *v',
		'',
	].join('\n');
	const dir = repoDir({ [CI]: text });
	const applied = syncRepo(dir, both(), []).applied.map((d) => d.code);
	expect(applied).toStrictEqual(['toolchain-pin']);
	expect(readFileSync(join(dir, CI), 'utf8')).toBe(text.replace('1.4.1', '1.4.5'));
	expect(checkRepo(dir, both(), []).findings.map((f) => [f.code, f.message])).toStrictEqual([
		[
			'action-input-pin',
			'the "version" input of foundry-rs/foundry-toolchain (line 6) is 1.4.5 under a YAML anchor that other places may read, the canon sets v1.10.1: set it by hand',
		],
	]);
});

test('both rules, an anchored literal at foundry and an alias at another key: this rule leaves the file alone', () => {
	const text = [
		'jobs:',
		'  a:',
		'    steps:',
		'      - uses: foundry-rs/foundry-toolchain@v1',
		'        with:',
		'          version: &v stable',
		'      - uses: oven-sh/setup-bun@v2',
		'        with:',
		'          bun-version: *v',
		'',
	].join('\n');
	const dir = repoDir({ [CI]: text });
	const applied = syncRepo(dir, both(), []).applied.map((d) => d.code);
	expect(applied).not.toContain('action-input-pin');
	expect(readFileSync(join(dir, CI), 'utf8')).not.toContain('v1.10.1');
});
