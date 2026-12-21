import type { Document, Node } from 'yaml';
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from 'yaml';

import type { TextEdit } from './text-edits.ts';
import { scalarSpan } from './text-edits.ts';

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
	/** Запись значения; undefined — входа нет или он пуст (`version:`). */
	readonly found: string | undefined;
	/** Строка значения, а без входа — строка `uses` шага; с 1. */
	readonly line: number;
	/** undefined — заменить однозначно нельзя, правят руками. */
	readonly edit: TextEdit | undefined;
}

// Запись, которую можно вставить в YAML без кавычек и экранирования.
const SAFE_VALUE = /^[\w.+-]*$/;

// Ссылка на якорь читается по месту определения.
function target(node: unknown, doc: Document.Parsed): unknown {
	return isAlias(node) ? node.resolve(doc) : node;
}

function rangeStart(node: unknown): number | undefined {
	const range = (node as { range?: [number, number, number] | null } | null)?.range;
	return range?.[0];
}

/** Расхождения в тексте workflow или composite action, в порядке строк. */
export function inputMismatches(text: string, pins: readonly ActionInputPin[]): InputMismatch[] {
	const doc = parseDocument(text);
	if (doc.errors.length > 0 || pins.length === 0) return [];
	const lineOf = (offset: number) => text.slice(0, offset).split('\n').length;
	const found: { mismatch: InputMismatch; node: unknown }[] = [];
	// Одно значение, на которое ссылаются несколько шагов одного pin, — одно расхождение.
	const seen = new Map<ActionInputPin, Set<unknown>>(pins.map((pin) => [pin, new Set()]));
	// Значение, до которого дошли шаги разных pin, не заменяется: версии у pin могут быть разные.
	const reached = new Map<unknown, Set<ActionInputPin>>();
	visit(doc, {
		Map: (_key, step, path) => {
			if (!isSeq(path.at(-1))) return;
			const uses = step.get('uses', true);
			if (!isScalar(uses) || typeof uses.value !== 'string') return;
			const action = uses.value.split('@')[0];
			const usesLine = lineOf(rangeStart(step.items.find((p) => p.value === uses)?.key) ?? 0);
			const withMap = target(step.get('with', true), doc);
			for (const pin of pins) {
				if (pin.action !== action) continue;
				const value = isMap(withMap) ? target(withMap.get(pin.input, true), doc) : undefined;
				if (value === undefined || (isScalar(value) && value.value === null)) {
					found.push({
						mismatch: { pin, found: undefined, line: usesLine, edit: undefined },
						node: undefined,
					});
					continue;
				}
				reached.set(value, (reached.get(value) ?? new Set()).add(pin));
				const done = seen.get(pin);
				if (done?.has(value)) continue;
				done?.add(value);
				const mismatch = compare(value, pin, text, lineOf);
				if (mismatch !== undefined) found.push({ mismatch, node: value });
			}
		},
	});
	return found
		.map(({ mismatch, node }) =>
			node !== undefined && (reached.get(node)?.size ?? 0) > 1
				? { ...mismatch, edit: undefined }
				: mismatch,
		)
		.toSorted((a, b) => a.line - b.line);
}

function compare(
	value: unknown,
	pin: ActionInputPin,
	text: string,
	lineOf: (offset: number) => number,
): InputMismatch | undefined {
	const expected = `${pin.prefix}${pin.version}`;
	if (isScalar(value) && value.value === expected) return undefined;
	const span = scalarSpan(value, text);
	if (span !== undefined) {
		if (span.source === expected) return undefined;
		const manual = span.source.includes('${{') || !SAFE_VALUE.test(expected);
		return {
			pin,
			found: span.source,
			line: lineOf(span.start),
			edit: manual
				? undefined
				: { start: span.start, end: span.start + span.source.length, text: expected },
		};
	}
	const start = rangeStart(value) ?? 0;
	const raw = isScalar(value) && typeof value.value === 'string' ? value.value : undefined;
	const end = (value as Node).range?.[1] ?? start;
	return {
		pin,
		found: raw ?? text.slice(start, end).trim(),
		line: lineOf(start),
		edit: undefined,
	};
}
