import { expect, test } from 'bun:test';

import { inputMismatches } from './action-input-pins.ts';
import { spliceText } from './text-edits.ts';

const PIN = {
	tool: 'foundry',
	action: 'foundry-rs/foundry-toolchain',
	input: 'version',
	prefix: 'v',
	version: '1.10.1',
} as const;
const OTHER = {
	tool: 'setup',
	action: 'actions/setup-thing',
	input: 'thing-version',
	prefix: '',
	version: '2.0.0',
} as const;
const wf = (tail: string, uses = 'foundry-rs/foundry-toolchain@v1') =>
	`jobs:\n  a:\n    steps:\n      - uses: ${uses}\n${tail}`;
const withVersion = (value: string) =>
	wf(`        with:\n          version: ${value}\n          cache: false\n`);
const synced = (text: string) =>
	spliceText(
		text,
		inputMismatches(text, [PIN]).flatMap((m) => (m.edit ? [m.edit] : [])),
	);

test.each(['v1.10.1', "'v1.10.1'", '"v1.10.1"', '>-\n            v1.10.1'])(
	'an input value %j equal to the pin is no mismatch',
	(value) => {
		expect(inputMismatches(withVersion(value), [PIN])).toStrictEqual([]);
	},
);

test('the first mismatch: entry, line and replacement', () => {
	const text = withVersion('v1.10.0');
	const start = text.indexOf('v1.10.0');
	expect(inputMismatches(text, [PIN])).toStrictEqual([
		{ pin: PIN, found: 'v1.10.0', line: 6, edit: { start, end: start + 7, text: 'v1.10.1' } },
	]);
});

test.each([
	['v1.10.0', 'v1.10.1'],
	['stable', 'v1.10.1'],
	['nightly', 'v1.10.1'],
	["'nightly-abc'", "'v1.10.1'"],
	['"stable"', '"v1.10.1"'],
	['1.10.1', 'v1.10.1'],
	['1.10', 'v1.10.1'],
	['v1.11.0 # why', 'v1.10.1 # why'],
	["''", "'v1.10.1'"],
])('a different value %j is replaced, quotes and comment stay intact', (from, to) => {
	expect(synced(withVersion(from))).toStrictEqual(withVersion(to));
});

test.each([
	'${{ matrix.foundry }}',
	'v${{ env.V }}',
	'[v1.10.0]',
	'{ v: v1.10.0 }',
	'|\n            v1.10.0',
	"'v1.10.0'''",
	String.raw`"\x61"`,
	'v1.10.0\n            v1.10.1',
])('value %j is fixed by hand: a mismatch without a replacement, on the value line', (value) => {
	const text = withVersion(value);
	expect(inputMismatches(text, [PIN])).toStrictEqual([
		{ pin: PIN, found: undefined, line: 6, edit: undefined, blocked: 'unplain' },
	]);
	expect(synced(text)).toStrictEqual(text);
});

test.each([
	'',
	'        with:\n',
	'        with:\n          cache: false\n',
	'        with:\n          version:\n',
])('the input is absent (tail %j): found is unset, no replacement, the step line', (tail) => {
	expect(inputMismatches(wf(tail), [PIN])).toStrictEqual([
		{ pin: PIN, found: undefined, line: 4, edit: undefined },
	]);
});

test('with that is neither a map nor an alias to a map has no input', () => {
	expect(inputMismatches(wf('        with: v1.10.0\n'), [PIN])).toStrictEqual([
		{ pin: PIN, found: undefined, line: 4, edit: undefined },
	]);
});

test.each([
	['another owner', wf('        with:\n          version: stable\n', 'other/foundry-toolchain@v1')],
	[
		'a longer name',
		wf('        with:\n          version: stable\n', 'foundry-rs/foundry-toolchain-x@v1'),
	],
	[
		'the same input on another action',
		wf('        with:\n          version: stable\n', 'actions/checkout@v4'),
	],
	[
		'uses in a job map',
		'jobs:\n  a:\n    uses: foundry-rs/foundry-toolchain@v1\n    with:\n      version: stable\n',
	],
	[
		'a commented-out step',
		'jobs:\n  a:\n    steps:\n      # - uses: foundry-rs/foundry-toolchain@v1\n      #   with:\n      #     version: stable\n      - run: x\n',
	],
	['a YAML error', 'jobs: [\n  - uses: foundry-rs/foundry-toolchain@v1\n'],
	['empty text', ''],
])('not a step or the wrong step: %s gives nothing', (_name, text) => {
	expect(inputMismatches(text, [PIN])).toStrictEqual([]);
});

test('an action pinned by SHA with a comment is found', () => {
	const sha = 'a'.repeat(40);
	const text = wf(
		'        with:\n          version: stable\n',
		`foundry-rs/foundry-toolchain@${sha} # v1.5.0`,
	);
	expect(inputMismatches(text, [PIN]).map((m) => m.found)).toStrictEqual(['stable']);
});

test('composite action: runs.steps', () => {
	const text =
		'runs:\n  using: composite\n  steps:\n    - uses: foundry-rs/foundry-toolchain@v1\n      with:\n        version: stable\n';
	expect(inputMismatches(text, [PIN]).map((m) => [m.found, m.line])).toStrictEqual([['stable', 6]]);
});

test('a step in a nested parallel is found', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - parallel:\n          - uses: foundry-rs/foundry-toolchain@v1\n            with:\n              version: stable\n';
	expect(inputMismatches(text, [PIN]).map((m) => [m.found, m.line])).toStrictEqual([['stable', 7]]);
});

test('an anchored with: one value gives one mismatch without a replacement', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: &f\n          version: v1.10.0\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: *f\n';
	expect(inputMismatches(text, [PIN]).map((m) => [m.found, m.line, m.edit])).toStrictEqual([
		['v1.10.0', 6, undefined],
	]);
});

test('an anchored with: when the first equals the version, the second is not reported as missing the input', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: &f\n          version: v1.10.1\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: *f\n';
	expect(inputMismatches(text, [PIN])).toStrictEqual([]);
});

test('the step line is the line of its uses key, not the first line of the step', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - name: setup\n        uses: foundry-rs/foundry-toolchain@v1\n';
	expect(inputMismatches(text, [PIN])).toStrictEqual([
		{ pin: PIN, found: undefined, line: 5, edit: undefined },
	]);
});

test('uses as an alias to an anchor: the step is read, the line is that of its own uses key', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: &u foundry-rs/foundry-toolchain@v1\n        with:\n          version: v1.10.1\n      - name: again\n        uses: *u\n';
	expect(inputMismatches(text, [PIN])).toStrictEqual([
		{ pin: PIN, found: undefined, line: 8, edit: undefined },
	]);
});

test('uses as an alias to another action: the step is not read', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: &u actions/checkout@v4\n      - uses: *u\n        with:\n          version: stable\n';
	expect(inputMismatches(text, [PIN])).toStrictEqual([]);
});

test('an anchored value is read where it is defined, once, without a replacement', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: foundry-rs/foundry-toolchain@v1\n        with:\n          version: &v stable\n      - uses: foundry-rs/foundry-toolchain@v1\n        with:\n          version: *v\n';
	const found = inputMismatches(text, [PIN]);
	expect(found.map((m) => [m.found, m.line, m.edit])).toStrictEqual([['stable', 6, undefined]]);
});

test('an anchor on the value only, with no aliases to it: no replacement, the reason is the anchor', () => {
	const text = withVersion('&v stable');
	expect(inputMismatches(text, [PIN])).toStrictEqual([
		{ pin: PIN, found: 'stable', line: 6, edit: undefined, blocked: 'anchor' },
	]);
});

test('an anchor on with: a replaceable value gives the anchor reason, an expression does not', () => {
	const anchored = wf('        with: &f\n          version: stable\n');
	expect(inputMismatches(anchored, [PIN]).map((m) => [m.found, m.blocked])).toStrictEqual([
		['stable', 'anchor'],
	]);
	const expression = wf('        with: &f\n          version: ${{ matrix.v }}\n');
	expect(inputMismatches(expression, [PIN])).toStrictEqual([
		{ pin: PIN, found: undefined, line: 6, edit: undefined, blocked: 'unplain' },
	]);
});

test('an anchor on the whole step changes nothing: there is a replacement', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - &s\n        uses: foundry-rs/foundry-toolchain@v1\n        with:\n          version: stable\n';
	const start = text.indexOf('stable');
	expect(inputMismatches(text, [PIN])).toStrictEqual([
		{ pin: PIN, found: 'stable', line: 7, edit: { start, end: start + 6, text: 'v1.10.1' } },
	]);
});

test('an anchored with without the input: each step is reported as missing it', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: &f\n          cache: false\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: *f\n';
	expect(inputMismatches(text, [PIN]).map((m) => [m.found, m.line])).toStrictEqual([
		[undefined, 4],
		[undefined, 7],
	]);
});

test('CRLF: the replacement leaves line endings alone', () => {
	const text = withVersion('v1.10.0').replaceAll('\n', '\r\n');
	expect(synced(text)).toStrictEqual(withVersion('v1.10.1').replaceAll('\n', '\r\n'));
});

test('two pins with different actions in one file: both, in line order', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: actions/setup-thing@v2\n        with:\n          thing-version: 1.0.0\n      - uses: foundry-rs/foundry-toolchain@v1\n        with:\n          version: stable\n';
	expect(inputMismatches(text, [PIN, OTHER]).map((m) => [m.pin.tool, m.line])).toStrictEqual([
		['setup', 6],
		['foundry', 9],
	]);
	expect(inputMismatches(text, [OTHER, PIN]).map((m) => m.pin.tool)).toStrictEqual([
		'setup',
		'foundry',
	]);
});

test('a value that YAML reads as a number is compared as written', () => {
	const pin = { ...PIN, prefix: '', version: '1.10' };
	expect(inputMismatches(withVersion('1.10'), [pin])).toStrictEqual([]);
});

test('two pins of one action are ordered by line, not by the pin list', () => {
	const channel = { ...PIN, tool: 'channel', input: 'channel' };
	const text = withVersion('stable');
	expect(inputMismatches(text, [PIN, channel]).map((m) => [m.pin.tool, m.line])).toStrictEqual([
		['channel', 4],
		['foundry', 6],
	]);
});

const TWO = {
	tool: 'setup',
	action: 'actions/setup-thing',
	input: 'version',
	prefix: 'v',
	version: '2.0.0',
} as const;
const SHARED_WITH =
	'jobs:\n  a:\n    steps:\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: &w\n          version: stable\n      - uses: actions/setup-thing@v2\n        with: *w\n';
const SHARED_VALUE =
	'jobs:\n  a:\n    steps:\n      - uses: foundry-rs/foundry-toolchain@v1\n        with:\n          version: &v stable\n      - uses: actions/setup-thing@v2\n        with:\n          version: *v\n';

test.each([
	['shared with', SHARED_WITH],
	['shared value', SHARED_VALUE],
])(
	'%s across two pins: both mismatches have no replacement, spliceText does not fail',
	(_name, text) => {
		const found = inputMismatches(text, [PIN, TWO]);
		expect(found.map((m) => [m.pin.tool, m.edit])).toStrictEqual([
			['foundry', undefined],
			['setup', undefined],
		]);
		expect(
			spliceText(
				text,
				found.flatMap((m) => (m.edit ? [m.edit] : [])),
			),
		).toBe(text);
	},
);

test('a shared value of two pins where one version matches: one mismatch without a replacement', () => {
	const text = SHARED_WITH.replace('stable', 'v1.10.1');
	const found = inputMismatches(text, [PIN, TWO]);
	expect(found.map((m) => [m.pin.tool, m.found, m.edit])).toStrictEqual([
		['setup', 'v1.10.1', undefined],
	]);
});

test('a single quote in the value: a mismatch without a replacement', () => {
	const found = inputMismatches(withVersion("'v1.10.0'''"), [PIN]);
	expect(found).toHaveLength(1);
	expect(found[0]?.edit).toBeUndefined();
});
