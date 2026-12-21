import { expect, test } from 'bun:test';
import { parseDocument } from 'yaml';

import { lineOf, scalarSpan, spliceText } from './text-edits.ts';

test('spliceText: смещения — в исходном тексте, порядок списка не важен', () => {
	const edits = [
		{ start: 4, end: 5, text: 'ВТОРОЕ' },
		{ start: 0, end: 1, text: 'П' },
	];
	expect(spliceText('a b c', edits)).toBe('П b ВТОРОЕ');
	expect(spliceText('a b c', [])).toBe('a b c');
});

test('spliceText: соседние участки — не пересечение, общий участок — ошибка', () => {
	expect(
		spliceText('ab', [
			{ start: 0, end: 1, text: 'x' },
			{ start: 1, end: 2, text: 'y' },
		]),
	).toBe('xy');
	expect(() =>
		spliceText('abc', [
			{ start: 0, end: 2, text: 'x' },
			{ start: 1, end: 3, text: 'y' },
		]),
	).toThrow('overlapping edits');
});

test('spliceText: вставка без удаления и две вставки в одной точке', () => {
	expect(spliceText('ac', [{ start: 1, end: 1, text: 'b' }])).toBe('abc');
	expect(
		spliceText('ac', [
			{ start: 1, end: 1, text: 'b' },
			{ start: 1, end: 1, text: 'B' },
		]),
	).toBe('abBc');
});

test('spliceText: вставка и замена с общим началом — вставка идёт первой, в любом порядке списка', () => {
	const replace = { start: 0, end: 1, text: 'x' };
	const insert = { start: 0, end: 0, text: 'i' };
	expect(spliceText('ab', [replace, insert])).toBe('ixb');
	expect(spliceText('ab', [insert, replace])).toBe('ixb');
});

test.each([
	['v: a', { source: 'a', start: 3, plain: true }],
	["v: 'a'", { source: 'a', start: 4, plain: false }],
	['v: "a"', { source: 'a', start: 4, plain: false }],
	['v: "\\x61"', undefined],
	["v: 'a'''", undefined],
	['v: |\n  a\n', undefined],
	['v: [a]', undefined],
])('scalarSpan: %j', (text, want) => {
	const value = parseDocument(text).get('v', true);
	expect(scalarSpan(value, text)).toStrictEqual(want);
});

test('lineOf: строка смещения с 1, смещение на переводе строки — в его строке', () => {
	expect(lineOf('a\nb\nc', 0)).toBe(1);
	expect(lineOf('a\nb\nc', 1)).toBe(1);
	expect(lineOf('a\nb\nc', 2)).toBe(2);
	expect(lineOf('a\r\nb', 3)).toBe(2);
	expect(lineOf('a\nb', 99)).toBe(2);
});
