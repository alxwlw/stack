import { isScalar } from 'yaml';

// Правка текста вставками по смещениям: участок [start, end) исходного текста заменяется на text.
// Модуль чистый и не знает ни правил, ни форматов: правила отдают списки вставок, применитель сливает
// списки одного файла и вызывает spliceText один раз.
export interface TextEdit {
	readonly start: number;
	readonly end: number;
	readonly text: string;
}

/** Текст с вставками; смещения — в исходном тексте, порядок в списке не важен. Пересечение — ошибка. */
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

/** Номер строки (с 1), в которой лежит смещение. */
export function lineOf(text: string, offset: number): number {
	return text.slice(0, offset).split('\n').length;
}

/** Однострочный скаляр YAML без кавычек или в кавычках: его запись и место; undefined — сырой текст не равен записи. */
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
	// YAML-escape в двойных кавычках и `''` в одинарных: `source` короче сырого текста, замена по смещениям
	// испортила бы строку. Сырое значение целиком — между кавычками или в пределах значения узла.
	const end = value.range[1] - (plain ? 0 : 1);
	if (text.slice(start, end) !== source) return undefined;
	return { source, start, plain };
}
