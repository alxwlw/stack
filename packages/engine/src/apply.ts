import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { applyEdits, modify } from 'jsonc-parser';
import {
	isCollection,
	isMap,
	isNode,
	isScalar,
	isSeq,
	type Node,
	parseDocument,
	type YAMLMap,
} from 'yaml';

import type { Change } from './findings.ts';
import { spliceText } from './text-edits.ts';

// singleQuote: oxfmt (canon .oxfmtrc.jsonc) formats YAML with singleQuote:true, and
// pnpm-workspace.yaml's own pre-existing catalogs already use single quotes for scoped names.
// New scoped-package keys (@foo/bar isn't a plain-scalar-safe start char) default to
// double quotes otherwise, so a freshly-synced workspace fails `oxfmt --check`.
// lineWidth: 0 — без переноса: по умолчанию yaml режет скаляры длиннее 80 колонок во
// всём документе, и sync переписал бы строки, к каталогам не относящиеся.
const YAML_OUTPUT = { singleQuote: true, lineWidth: 0 } as const;

const isBlank = (line: string | undefined) => line?.trim() === '';
const isComment = (line: string | undefined) => line?.trimStart().startsWith('#') === true;
const indentOf = (line: string) => line.length - line.trimStart().length;

// У узла из parseDocument диапазон есть всегда.
const rangeOf = (node: unknown) => (node as Node).range as [number, number, number];

// Во flow-словаре у записи нет своих строк: вырезается сама пара с запятой.
function cutFlowPair(text: string, map: YAMLMap, index: number): string {
	const start = (i: number) => rangeOf(map.items[i]?.key)[0];
	const end = (i: number) => rangeOf(map.items[i]?.value)[1];
	const last = index === map.items.length - 1;
	const from = last && index > 0 ? end(index - 1) : start(index);
	const to = last ? end(index) : start(index + 1);
	return text.slice(0, from) + text.slice(to);
}

// Есть ли запись по этому пути или глубже.
const within = (path: string[], prefix: string[]) =>
	prefix.every((segment, i) => String(path[i]) === segment);

// Запись вырезается строками исходного текста: в дереве yaml комментарий в строке ключа, блок через
// пустую строку и комментарий самой записи лежат одной строкой, и удаление узла уносит их все.
// Словарь из kept не уходит с ключом, даже опустев: в него ещё пишут. Такие пути копятся в emptied.
function deleteEntry(text: string, path: string[], kept: string[][], emptied: string[][]): string {
	const doc = parseDocument(text);
	const chain: { map: YAMLMap; index: number }[] = [];
	let node: unknown = doc.contents;
	for (const segment of path) {
		if (!isMap(node)) return text;
		// String(key): у узла-скаляра это его значение.
		const index = node.items.findIndex(({ key }) => String(key) === segment);
		if (index < 0) return text;
		chain.push({ map: node, index });
		node = node.items[index]?.value;
	}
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
	if (map.flow) return cutFlowPair(text, map, index);

	const lines = text.replace(/\n$/, '').split('\n');
	const lineOf = (offset: number) => text.slice(0, offset).split('\n').length - 1;
	// Диапазоны строк [первая, последняя]: ключ каждого уходящего уровня со своим комментарием.
	const ranges: [number, number][] = [];
	for (const level of chain.slice(top)) {
		const keyLine = lineOf(rangeOf(level.map.items[level.index]?.key)[0]);
		let first = keyLine;
		while (isComment(lines[first - 1])) first--;
		let last = keyLine;
		// Значение занимает строки только у самой записи: у ключей выше под ним — их дети.
		if (level === chain.at(-1) && isNode(node)) {
			last = Math.max(keyLine, lineOf(rangeOf(node)[1] - 1));
			// Хвост из пустых строк — не значение; комментарии под словарём принадлежат соседу.
			while (
				last > keyLine &&
				(isBlank(lines[last]) || (isCollection(node) && isComment(lines[last])))
			) {
				last--;
			}
		}
		const previous = ranges.at(-1);
		if (previous && first <= previous[1] + 1) previous[1] = Math.max(previous[1], last);
		else ranges.push([first, last]);
	}
	// Комментарии, оставшиеся от опустевших словарей, встают на уровень самого верхнего ключа.
	const [head, tail] = [ranges[0] as [number, number], ranges.at(-1) as [number, number]];
	const margin = ' '.repeat(indentOf(lines[head[1]] ?? ''));
	for (let i = head[1] + 1; i < tail[0]; i++) {
		if (isComment(lines[i])) lines[i] = margin + (lines[i] as string).trimStart();
	}
	for (const [first, last] of ranges.reverse()) {
		const indent = indentOf(lines[last] ?? '');
		lines.splice(first, last - first + 1);
		const above = lines[first - 1];
		// Пустые строки с двух сторон не складываются, а под ключом родителя пустая строка не нужна.
		if (above === undefined || isBlank(above) || (!isComment(above) && indentOf(above) < indent)) {
			while (isBlank(lines[first])) lines.splice(first, 1);
		}
		if (first === lines.length) while (isBlank(lines.at(-1))) lines.pop();
	}
	return lines.map((line) => `${line}\n`).join('');
}

// Удаления идут по исходному тексту, записи — после них и через yaml: он переносит комментарий из
// строки ключа на свою строку, и удаление следом приняло бы его за комментарий записи. Итог тот же,
// что у порядка «записи, потом удаления»: запись под удаляемым путём не выполняется.
function renderYaml(file: string, current: string, changes: Change[]): string {
	const deletes = changes.flatMap((c) => (c.kind === 'yaml-delete' ? [c.path] : []));
	const writes = changes.flatMap((c) =>
		(c.kind === 'yaml-set' || c.kind === 'yaml-append') &&
		!deletes.some((path) => within(c.path.map(String), path))
			? [c]
			: [],
	);
	const kept = writes.map((c) => c.path.map(String));
	const emptied: string[][] = [];
	let text = current;
	for (const path of deletes) text = deleteEntry(text, path, kept, emptied);
	if (deletes.length > 0 && writes.length === 0) return text;

	const doc = parseDocument(text);
	// Опустевший словарь остался ключом без значения: setIn в такой не пишет.
	for (const path of emptied) {
		const node = doc.getIn(path, true);
		if (path.length > 0 && isScalar(node) && node.value === null) {
			const map = doc.createNode({});
			map.flow = false;
			// Комментарий из строки ключа встаёт над записью, а не под ней.
			const comments = [node.commentBefore, node.comment].filter(Boolean);
			if (comments.length > 0) map.commentBefore = comments.join('\n');
			doc.setIn(path, map);
		}
	}
	for (const c of writes) {
		// setIn создаёт недостающие узлы и не трогает соседей и их комментарии.
		if (c.kind === 'yaml-set') doc.setIn(c.path, c.value);
		else {
			const node = doc.getIn(c.path, true);
			if (isSeq(node)) node.add(doc.createNode(c.value));
			else if (node === undefined || (isScalar(node) && node.value === null)) {
				// yaml держит комментарии пустого ключа на null-скаляре: переносим на новую последовательность.
				const seq = doc.createNode([c.value]);
				if (node?.comment) seq.comment = node.comment;
				if (node?.commentBefore) seq.commentBefore = node.commentBefore;
				doc.setIn(c.path, seq);
			} else throw new Error(`${file}: ${c.path.join('.')} is not a sequence`);
		}
	}
	return doc.toString(YAML_OUTPUT);
}

function renderFile(file: string, current: string | undefined, changes: Change[]): string {
	// Список по файлу не бывает пустым: правки группирует renderChanges.
	const first = changes[0] as Change;
	// Совместимость по формату файла: yaml-set, yaml-append и yaml-delete — один формат.
	const format = (c: Change) =>
		c.kind === 'yaml-append' || c.kind === 'yaml-delete' ? 'yaml-set' : c.kind;
	if (changes.some((c) => format(c) !== format(first))) {
		throw new Error(`conflicting changes for ${file}`);
	}
	if (first.kind === 'write') {
		// Несколько write в один файл: побеждает последний (дубликат dest ловит canon.test.ts).
		let content = '';
		for (const c of changes) if (c.kind === 'write') content = c.content;
		return content;
	}
	if (first.kind === 'splice') {
		if (current === undefined) throw new Error(`${file}: splice needs the file`);
		// Правки splice разных находок одного файла — один список смещений в исходном тексте.
		const edits = changes.flatMap((c) => (c.kind === 'splice' ? c.edits : []));
		try {
			return spliceText(current, edits);
		} catch {
			throw new Error(`conflicting changes for ${file}`);
		}
	}
	if (format(first) === 'yaml-set') return renderYaml(file, current ?? '', changes);
	let text = current ?? '';
	for (const c of changes) {
		// modify+applyEdits меняет только значение поля: отступы и порядок ключей остаются.
		if (c.kind === 'json-set') text = applyEdits(text, modify(text, c.path, c.value, {}));
	}
	return text;
}

// Чистая часть: текущее содержимое (undefined — файла нет) + правки → итог по одному на файл.
export function renderChanges(
	current: ReadonlyMap<string, string | undefined>,
	changes: readonly Change[],
): Map<string, string> {
	const byFile = new Map<string, Change[]>();
	for (const c of changes) byFile.set(c.file, [...(byFile.get(c.file) ?? []), c]);
	const out = new Map<string, string>();
	for (const [file, list] of byFile) out.set(file, renderFile(file, current.get(file), list));
	return out;
}

// Текущее содержимое берётся из снимка репозитория (нет ключа — нет файла), диск не читается;
// не больше одной записи на файл.
export function applyChanges(
	root: string,
	changes: readonly Change[],
	current: ReadonlyMap<string, string>,
): void {
	for (const [file, content] of renderChanges(current, changes)) {
		const target = join(root, file);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	}
}
