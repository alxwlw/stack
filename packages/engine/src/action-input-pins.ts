import type { Document } from 'yaml';
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from 'yaml';

import type { TextEdit } from './text-edits.ts';
import { lineOf, scalarSpan } from './text-edits.ts';

export interface ActionInputPin {
	/** Имя для текста находки. */
	readonly tool: string;
	readonly action: string;
	readonly input: string;
	/** Текст перед версией; после проверки всегда строка, '' по умолчанию. */
	readonly prefix: string;
	readonly version: string;
}
export interface ActionInputPinParams {
	readonly pins: readonly ActionInputPin[];
}
/** Шаг, у которого вход не равен `<prefix><version>`. */
export interface InputMismatch {
	readonly pin: ActionInputPin;
	/** Запись значения; undefined — входа нет, он пуст (`version:`) или значение не простое (`blocked: 'unplain'`). */
	readonly found: string | undefined;
	/** Строка значения, а без входа — строка `uses` шага; с 1. */
	readonly line: number;
	/** undefined — заменить однозначно нельзя, правят руками. */
	readonly edit: TextEdit | undefined;
	/**
	 * Почему вставки нет, когда вход есть: `anchor` — простое значение под якорем (`found` — его запись),
	 * `unplain` — выражение, блок, карта, список, значение на нескольких строках или в кавычках с экранированием.
	 * У шага без входа поля нет.
	 */
	readonly blocked?: 'anchor' | 'unplain';
}

// Ссылка на якорь читается по месту определения.
function target(node: unknown, doc: Document.Parsed): unknown {
	return isAlias(node) ? node.resolve(doc) : node;
}

/** Значение входа, которое канон ждёт: `<prefix><version>`. */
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

/** Расхождения в тексте workflow или composite action, в порядке строк. */
export function inputMismatches(text: string, pins: readonly ActionInputPin[]): InputMismatch[] {
	const doc = parseDocument(text);
	if (doc.errors.length > 0 || pins.length === 0) return [];
	const found: InputMismatch[] = [];
	// Одно значение, на которое ссылаются несколько шагов одного pin, — одно расхождение.
	const seen = new Map<ActionInputPin, Set<unknown>>(pins.map((pin) => [pin, new Set()]));
	visit(doc, {
		Map: (_key, step, path) => {
			if (!isSeq(path.at(-1))) return;
			const rawUses = step.get('uses', true);
			const uses = target(rawUses, doc);
			if (!isScalar(uses) || typeof uses.value !== 'string') return;
			const action = uses.value.split('@')[0];
			// Строка — ключа `uses` самого шага, и когда значение взято по ссылке.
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
				// Литерал под якорем (за ссылкой стоит якорь же) могут читать другой шаг, другой ключ или другое правило.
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
