import type { Document } from 'yaml';
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from 'yaml';

import type { TextEdit } from './text-edits.ts';
import { lineOf, scalarSpan } from './text-edits.ts';

export interface ActionInputPin {
	/** Name used in the finding text. */
	readonly tool: string;
	readonly action: string;
	readonly input: string;
	/** Text before the version; always a string after validation, '' by default. */
	readonly prefix: string;
	readonly version: string;
}
export interface ActionInputPinParams {
	readonly pins: readonly ActionInputPin[];
}
/** A step whose input does not equal `<prefix><version>`. */
export interface InputMismatch {
	readonly pin: ActionInputPin;
	/**
	 * The value as written; undefined — there is no input, it is empty (`version:`) or the value is not plain
	 * (`blocked: 'unplain'`).
	 */
	readonly found: string | undefined;
	/** Line of the value, and without an input the line of the step's `uses`; 1-based. */
	readonly line: number;
	/** undefined — no unambiguous replacement is possible, it is fixed by hand. */
	readonly edit: TextEdit | undefined;
	/**
	 * Why there is no insertion although the input is there: `anchor` — a plain value under an anchor (`found` holds it
	 * as written), `unplain` — an expression, a block, a map, a list, a value on several lines or in quotes with escapes.
	 * A step without the input does not have the field.
	 */
	readonly blocked?: 'anchor' | 'unplain';
}

// A reference to an anchor is read at the place of the definition.
function target(node: unknown, doc: Document.Parsed): unknown {
	return isAlias(node) ? node.resolve(doc) : node;
}

/** The input value the canon expects: `<prefix><version>`. */
export function wantedValue(pin: Pick<ActionInputPin, 'prefix' | 'version'>): string {
	return `${pin.prefix}${pin.version}`;
}

function hasAnchor(node: unknown): boolean {
	return (node as { anchor?: string } | null)?.anchor !== undefined;
}

function rangeStart(node: unknown): number | undefined {
	const range = (node as { range?: [number, number, number] | null } | null)?.range;
	return range?.[0];
}

/** Mismatches in the text of a workflow or composite action, in line order. */
export function inputMismatches(text: string, pins: readonly ActionInputPin[]): InputMismatch[] {
	const doc = parseDocument(text);
	if (doc.errors.length > 0 || pins.length === 0) return [];
	const found: InputMismatch[] = [];
	// One value referenced by several steps of one pin is one mismatch.
	const seen = new Map<ActionInputPin, Set<unknown>>(pins.map((pin) => [pin, new Set()]));
	visit(doc, {
		Map: (_key, step, path) => {
			if (!isSeq(path.at(-1))) return;
			const rawUses = step.get('uses', true);
			const uses = target(rawUses, doc);
			if (!isScalar(uses) || typeof uses.value !== 'string') return;
			const action = uses.value.split('@')[0];
			// The line is that of the step's own `uses` key, even when the value is taken by reference.
			const usesLine = lineOf(
				text,
				rangeStart(step.items.find((p) => p.value === rawUses)?.key) ?? 0,
			);
			const withMap = target(step.get('with', true), doc);
			for (const pin of pins) {
				if (pin.action !== action) continue;
				const raw = isMap(withMap) ? withMap.get(pin.input, true) : undefined;
				const value = target(raw, doc);
				if (value === undefined || (isScalar(value) && value.value === null)) {
					found.push({ pin, found: undefined, line: usesLine, edit: undefined });
					continue;
				}
				// A literal under an anchor (behind a reference there is an anchor too) may be read by another step, key or
				// rule.
				const shared = hasAnchor(withMap) || hasAnchor(value);
				const done = seen.get(pin);
				if (done?.has(value)) continue;
				done?.add(value);
				const mismatch = compare(value, pin, text, shared);
				if (mismatch !== undefined) found.push(mismatch);
			}
		},
	});
	return found.toSorted((a, b) => a.line - b.line);
}

function compare(
	value: unknown,
	pin: ActionInputPin,
	text: string,
	shared: boolean,
): InputMismatch | undefined {
	const expected = wantedValue(pin);
	if (isScalar(value) && value.value === expected) return undefined;
	const span = scalarSpan(value, text);
	if (span !== undefined) {
		if (span.source === expected) return undefined;
		const line = lineOf(text, span.start);
		if (span.source.includes('${{')) {
			return { pin, found: undefined, line, edit: undefined, blocked: 'unplain' };
		}
		if (shared) return { pin, found: span.source, line, edit: undefined, blocked: 'anchor' };
		return {
			pin,
			found: span.source,
			line,
			edit: { start: span.start, end: span.start + span.source.length, text: expected },
		};
	}
	return {
		pin,
		found: undefined,
		line: lineOf(text, rangeStart(value) ?? 0),
		edit: undefined,
		blocked: 'unplain',
	};
}
