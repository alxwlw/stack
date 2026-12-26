import { isScalar } from 'yaml';

// Editing text by insertions at offsets: the span [start, end) of the source text is replaced by text.
// The module is pure and knows no rules (only scalarSpan knows a format, YAML): rules return lists of insertions, the
// applier merges the lists of one file and calls spliceText once.
export interface TextEdit {
	readonly start: number;
	readonly end: number;
	readonly text: string;
}

/** Text with insertions; offsets are in the source text, order in the list does not matter. An overlap is an error. */
export function spliceText(text: string, edits: readonly TextEdit[]): string {
	const sorted = edits.toSorted((a, b) => a.start - b.start || a.end - b.end);
	let result = '';
	let cursor = 0;
	for (const edit of sorted) {
		if (edit.start < cursor) throw new Error('overlapping edits');
		result += text.slice(cursor, edit.start) + edit.text;
		cursor = edit.end;
	}
	return result + text.slice(cursor);
}

/** The line number (from 1) the offset lies on. */
export function lineOf(text: string, offset: number): number {
	return text.slice(0, offset).split('\n').length;
}

/** A one-line YAML scalar, plain or quoted: its text and place; undefined — not one, or raw text differs from it. */
export function scalarSpan(
	value: unknown,
	text: string,
): { source: string; start: number; plain: boolean } | undefined {
	if (!isScalar(value) || value.range === null || value.range === undefined) return undefined;
	if (value.type !== 'PLAIN' && value.type !== 'QUOTE_SINGLE' && value.type !== 'QUOTE_DOUBLE')
		return undefined;
	const source: unknown = value.source;
	if (typeof source !== 'string') return undefined;
	const plain = value.type === 'PLAIN';
	const start = value.range[0] + (plain ? 0 : 1);
	// YAML escapes in double quotes and `''` in single quotes: `source` is shorter than the raw text, and replacing by
	// offsets would corrupt the string. The whole raw value is between the quotes or within the node's value.
	const end = value.range[1] - (plain ? 0 : 1);
	if (text.slice(start, end) !== source) return undefined;
	return { source, start, plain };
}
