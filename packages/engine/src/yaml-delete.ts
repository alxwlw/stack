// Удаление записи YAML: вырезаются строки записи из исходного текста. В дереве yaml комментарий в строке
// ключа, блок через пустую строку и комментарий самой записи лежат одной строкой, и удаление узла уносит
// их все.
import {
	type Document,
	isMap,
	isScalar,
	type Node,
	parseDocument,
	visit,
	type YAMLMap,
} from 'yaml';

// singleQuote: oxfmt (canon .oxfmtrc.jsonc) formats YAML with singleQuote:true, and
// pnpm-workspace.yaml's own pre-existing catalogs already use single quotes for scoped names.
// New scoped-package keys (@foo/bar isn't a plain-scalar-safe start char) default to
// double quotes otherwise, so a freshly-synced workspace fails `oxfmt --check`.
// lineWidth: 0 — без переноса: по умолчанию yaml режет скаляры длиннее 80 колонок во
// всём документе, и sync переписал бы строки, к каталогам не относящиеся.
export const YAML_OUTPUT = { singleQuote: true, lineWidth: 0 } as const;

const isBlank = (line: string | undefined) => line?.trim() === '';
const isComment = (line: string | undefined) => line?.trimStart().startsWith('#') === true;
const indentOf = (line: string) => line.length - line.trimStart().length;

// У узла из parseDocument диапазон есть всегда.
const rangeOf = (node: unknown) => (node as Node).range as [number, number, number];

// Есть ли запись по этому пути или глубже.
export const within = (path: string[], prefix: string[]) =>
	prefix.every((segment, i) => String(path[i]) === segment);

// Место записи: словари от верхнего к своему с номером пары в каждом и значение записи.
interface Place {
	chain: { map: YAMLMap; index: number }[];
	node: unknown;
}

function find(doc: Document, path: readonly string[]): Place | undefined {
	const chain: Place['chain'] = [];
	let node: unknown = doc.contents;
	for (const segment of path) {
		if (!isMap(node)) return undefined;
		// String(key): у узла-скаляра это его значение.
		const index = node.items.findIndex(({ key }) => String(key) === segment);
		if (index < 0) return undefined;
		chain.push({ map: node, index });
		node = node.items[index]?.value;
	}
	return { chain, node };
}

// Удаляется только то, что просит план, — версия в одну строку: для остального пришлось бы искать, где
// кончается вложенное значение, а на якорь или ссылку смотрит другое место файла.
function isOneLineScalar(node: unknown, text: string): boolean {
	if (!isScalar(node) || node.value === null || node.anchor) return false;
	const [start, end] = rangeOf(node);
	return !text.slice(start, end).includes('\n');
}

// Почему запись не удаляется; undefined — удаляется. Якорь словаря или ключа на пути мешает так же, как якорь
// значения: по ссылке на словарь запись видна и в другом месте, а опустевший словарь уходит вместе с якорем.
function refusal({ chain, node }: Place, text: string): string | undefined {
	const anchored = chain.some(({ map, index }) => {
		const key = map.items[index]?.key;
		return map.anchor || (isScalar(key) && key.anchor);
	});
	if (anchored) return 'is under a YAML anchor';
	return isOneLineScalar(node, text) ? undefined : 'is not a one-line scalar without an anchor';
}

/** Удалит ли deleteEntry запись документа, разобранного из text: нет записи или есть причина отказа — false. */
export function deletable(doc: Document, text: string, path: readonly string[]): boolean {
	const place = find(doc, path);
	return place !== undefined && refusal(place, text) === undefined;
}

// Строки, продолжающие многострочный скаляр: `#` в них — часть значения, а не комментарий.
function contentLines(doc: Document, lineOf: (offset: number) => number): Set<number> {
	const content = new Set<number>();
	visit(doc, (_, node) => {
		if (!isScalar(node)) return;
		const [start, end] = rangeOf(node);
		for (let line = lineOf(start) + 1; line <= lineOf(end - 1); line++) content.add(line);
	});
	return content;
}

// Словарь из kept не уходит с ключом, даже опустев: в него ещё пишут. Такие пути копятся в emptied.
// Задан later — удаление из flow-словаря только откладывается в него: перезапись файла переносит
// комментарий из строки ключа, и вырезать строки можно лишь до неё.
export function deleteEntry(
	file: string,
	text: string,
	path: string[],
	kept: string[][],
	emptied: string[][],
	later?: string[][],
): string {
	const doc = parseDocument(text);
	const place = find(doc, path);
	if (place === undefined) return text;
	const reason = refusal(place, text);
	if (reason !== undefined) throw new Error(`${file}: ${path.join('.')} ${reason}`);
	const { chain } = place;
	// Словарь, опустевший от удаления, уходит вместе с ключом — вверх до верхнего ключа файла.
	let top = chain.length - 1;
	while (chain[top]?.map.items.length === 1) {
		const own = path.slice(0, top);
		if (top === 0 || kept.some((write) => within(write, own))) {
			emptied.push(own);
			break;
		}
		top--;
	}
	const { map, index } = chain[top] as (typeof chain)[number];
	// Во flow-словаре у записи нет своих строк: пару убирает yaml и переписывает файл.
	if (map.flow) {
		if (later) {
			later.push(path);
			return text;
		}
		map.items.splice(index, 1);
		return doc.toString(YAML_OUTPUT);
	}

	const lines = text.replace(/\n$/, '').split('\n');
	const lineOf = (offset: number) => text.slice(0, offset).split('\n').length - 1;
	const content = contentLines(doc, lineOf);
	// Диапазоны строк [первая, последняя]: ключ каждого уходящего уровня со своим комментарием.
	const ranges: [number, number][] = [];
	for (const level of chain.slice(top)) {
		const pair = level.map.items[level.index];
		const keyLine = lineOf(rangeOf(pair?.key)[0]);
		let first = keyLine;
		while (isComment(lines[first - 1]) && !content.has(first - 1)) first--;
		// Сама запись и опустевший flow-словарь уходят со значением; у ключей выше под ним — их дети.
		const whole = !isMap(pair?.value) || pair.value.flow === true;
		const last = whole ? lineOf(rangeOf(pair?.value)[1] - 1) : keyLine;
		const previous = ranges.at(-1);
		if (previous && first <= previous[1] + 1) previous[1] = Math.max(previous[1], last);
		else ranges.push([first, last]);
		if (whole) break;
	}
	// Комментарии, оставшиеся от опустевших словарей, встают на уровень самого верхнего ключа.
	const [head, tail] = [ranges[0] as [number, number], ranges.at(-1) as [number, number]];
	const margin = ' '.repeat(indentOf(lines[lineOf(rangeOf(map.items[index]?.key)[0])] ?? ''));
	for (let i = head[1] + 1; i < tail[0]; i++) {
		if (isComment(lines[i])) lines[i] = margin + (lines[i] as string).trimStart();
	}
	for (const [first, last] of ranges.reverse()) {
		const indent = indentOf(lines[last] ?? '');
		lines.splice(first, last - first + 1);
		const above = lines[first - 1];
		// Пустые строки с двух сторон не складываются, а под ключом родителя пустая строка не нужна.
		if (above === undefined || isBlank(above) || indentOf(above) < indent) {
			while (isBlank(lines[first])) lines.splice(first, 1);
		}
		// Строки выше first не сдвигались, поэтому номера content для них ещё верны.
		if (first !== lines.length) continue;
		while (isBlank(lines.at(-1)) && !content.has(lines.length - 1)) lines.pop();
	}
	return lines.map((line) => `${line}\n`).join('');
}
