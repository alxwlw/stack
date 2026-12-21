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
	'равное значение входа %j — расхождения нет',
	(value) => {
		expect(inputMismatches(withVersion(value), [PIN])).toStrictEqual([]);
	},
);

test('первое расхождение: запись, строка и вставка', () => {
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
	['v1.11.0 # почему', 'v1.10.1 # почему'],
	["''", "'v1.10.1'"],
])('другое значение %j заменяется, кавычки и комментарий целы', (from, to) => {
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
])('значение %j правят руками: расхождение без вставки, строка значения', (value) => {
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
])('входа нет (хвост %j): found не задан, вставки нет, строка шага', (tail) => {
	expect(inputMismatches(wf(tail), [PIN])).toStrictEqual([
		{ pin: PIN, found: undefined, line: 4, edit: undefined },
	]);
});

test('with, не карта и не ссылка на карту, — входа нет', () => {
	expect(inputMismatches(wf('        with: v1.10.0\n'), [PIN])).toStrictEqual([
		{ pin: PIN, found: undefined, line: 4, edit: undefined },
	]);
});

test.each([
	[
		'чужой владелец',
		wf('        with:\n          version: stable\n', 'other/foundry-toolchain@v1'),
	],
	[
		'длиннее имя',
		wf('        with:\n          version: stable\n', 'foundry-rs/foundry-toolchain-x@v1'),
	],
	[
		'тот же вход у другого action',
		wf('        with:\n          version: stable\n', 'actions/checkout@v4'),
	],
	[
		'uses в карте job',
		'jobs:\n  a:\n    uses: foundry-rs/foundry-toolchain@v1\n    with:\n      version: stable\n',
	],
	[
		'закомментированный шаг',
		'jobs:\n  a:\n    steps:\n      # - uses: foundry-rs/foundry-toolchain@v1\n      #   with:\n      #     version: stable\n      - run: x\n',
	],
	['ошибка YAML', 'jobs: [\n  - uses: foundry-rs/foundry-toolchain@v1\n'],
	['пустой текст', ''],
])('не шаг или не тот шаг: %s — пусто', (_name, text) => {
	expect(inputMismatches(text, [PIN])).toStrictEqual([]);
});

test('action по SHA с комментарием находится', () => {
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

test('шаг во вложенном parallel находится', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - parallel:\n          - uses: foundry-rs/foundry-toolchain@v1\n            with:\n              version: stable\n';
	expect(inputMismatches(text, [PIN]).map((m) => [m.found, m.line])).toStrictEqual([['stable', 7]]);
});

test('якорь with: одно значение — одно расхождение без вставки', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: &f\n          version: v1.10.0\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: *f\n';
	expect(inputMismatches(text, [PIN]).map((m) => [m.found, m.line, m.edit])).toStrictEqual([
		['v1.10.0', 6, undefined],
	]);
});

test('якорь with: первый равен версии — второй не «входа нет»', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: &f\n          version: v1.10.1\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: *f\n';
	expect(inputMismatches(text, [PIN])).toStrictEqual([]);
});

test('строка шага — строка его ключа uses, а не первая строка шага', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - name: setup\n        uses: foundry-rs/foundry-toolchain@v1\n';
	expect(inputMismatches(text, [PIN])).toStrictEqual([
		{ pin: PIN, found: undefined, line: 5, edit: undefined },
	]);
});

test('uses — ссылка на якорь: шаг читается, строка — его собственного ключа uses', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: &u foundry-rs/foundry-toolchain@v1\n        with:\n          version: v1.10.1\n      - name: again\n        uses: *u\n';
	expect(inputMismatches(text, [PIN])).toStrictEqual([
		{ pin: PIN, found: undefined, line: 8, edit: undefined },
	]);
});

test('uses — ссылка на другой action: шаг не читается', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: &u actions/checkout@v4\n      - uses: *u\n        with:\n          version: stable\n';
	expect(inputMismatches(text, [PIN])).toStrictEqual([]);
});

test('якорь значения читается по месту определения, один раз, без вставки', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: foundry-rs/foundry-toolchain@v1\n        with:\n          version: &v stable\n      - uses: foundry-rs/foundry-toolchain@v1\n        with:\n          version: *v\n';
	const found = inputMismatches(text, [PIN]);
	expect(found.map((m) => [m.found, m.line, m.edit])).toStrictEqual([['stable', 6, undefined]]);
});

test('якорь только на значении, без ссылок на него: вставки нет, причина — якорь', () => {
	const text = withVersion('&v stable');
	expect(inputMismatches(text, [PIN])).toStrictEqual([
		{ pin: PIN, found: 'stable', line: 6, edit: undefined, blocked: 'anchor' },
	]);
});

test('якорь на with: заменяемое значение — причина якорь, выражение — нет', () => {
	const anchored = wf('        with: &f\n          version: stable\n');
	expect(inputMismatches(anchored, [PIN]).map((m) => [m.found, m.blocked])).toStrictEqual([
		['stable', 'anchor'],
	]);
	const expression = wf('        with: &f\n          version: ${{ matrix.v }}\n');
	expect(inputMismatches(expression, [PIN])).toStrictEqual([
		{ pin: PIN, found: undefined, line: 6, edit: undefined, blocked: 'unplain' },
	]);
});

test('якорь на всём шаге ничего не меняет: вставка есть', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - &s\n        uses: foundry-rs/foundry-toolchain@v1\n        with:\n          version: stable\n';
	const start = text.indexOf('stable');
	expect(inputMismatches(text, [PIN])).toStrictEqual([
		{ pin: PIN, found: 'stable', line: 7, edit: { start, end: start + 6, text: 'v1.10.1' } },
	]);
});

test('якорь with без входа: у каждого шага своё «входа нет»', () => {
	const text =
		'jobs:\n  a:\n    steps:\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: &f\n          cache: false\n      - uses: foundry-rs/foundry-toolchain@v1\n        with: *f\n';
	expect(inputMismatches(text, [PIN]).map((m) => [m.found, m.line])).toStrictEqual([
		[undefined, 4],
		[undefined, 7],
	]);
});

test('CRLF: замена не трогает концы строк', () => {
	const text = withVersion('v1.10.0').replaceAll('\n', '\r\n');
	expect(synced(text)).toStrictEqual(withVersion('v1.10.1').replaceAll('\n', '\r\n'));
});

test('два pin с разными action в одном файле — оба, в порядке строк', () => {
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

test('значение, которое YAML читает числом, сверяется по записи', () => {
	const pin = { ...PIN, prefix: '', version: '1.10' };
	expect(inputMismatches(withVersion('1.10'), [pin])).toStrictEqual([]);
});

test('два pin одного action: порядок по строкам, а не по списку pin', () => {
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
	['общий with', SHARED_WITH],
	['общее значение', SHARED_VALUE],
])('%s у двух pin: оба расхождения без вставки, spliceText не падает', (_name, text) => {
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
});

test('общее значение у двух pin, у одного версия сошлась: одно расхождение без вставки', () => {
	const text = SHARED_WITH.replace('stable', 'v1.10.1');
	const found = inputMismatches(text, [PIN, TWO]);
	expect(found.map((m) => [m.pin.tool, m.found, m.edit])).toStrictEqual([
		['setup', 'v1.10.1', undefined],
	]);
});

test('одинарная кавычка в значении: расхождение без вставки', () => {
	const found = inputMismatches(withVersion("'v1.10.0'''"), [PIN]);
	expect(found).toHaveLength(1);
	expect(found[0]?.edit).toBeUndefined();
});
