import { expect, test } from 'bun:test';
import { parseDocument } from 'yaml';

import { lineOf, scalarSpan, spliceText } from './text-edits.ts';

test('spliceText: offsets are in the source text, the order of the list does not matter', () => {
	const edits = [
		{ start: 4, end: 5, text: 'SÉCOND' },
		{ start: 0, end: 1, text: 'É' },
	];
	expect(spliceText('a b c', edits)).toBe('É b SÉCOND');
	expect(spliceText('a b c', [])).toBe('a b c');
});

test('spliceText: adjacent spans are not an overlap, a shared span is an error', () => {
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

test('spliceText: an insertion without a deletion and two insertions at one point', () => {
	expect(spliceText('ac', [{ start: 1, end: 1, text: 'b' }])).toBe('abc');
	expect(
		spliceText('ac', [
			{ start: 1, end: 1, text: 'b' },
			{ start: 1, end: 1, text: 'B' },
		]),
	).toBe('abBc');
});

test('spliceText: an insertion and a replacement with a common start: the insertion goes first, in any list order', () => {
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

test('lineOf: the line of an offset counts from 1, an offset on a newline is in its line', () => {
	expect(lineOf('a\nb\nc', 0)).toBe(1);
	expect(lineOf('a\nb\nc', 1)).toBe(1);
	expect(lineOf('a\nb\nc', 2)).toBe(2);
	expect(lineOf('a\r\nb', 3)).toBe(2);
	expect(lineOf('a\nb', 99)).toBe(2);
});
