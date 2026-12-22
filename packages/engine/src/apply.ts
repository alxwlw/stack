import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { applyEdits, modify } from 'jsonc-parser';
import { type Document, isScalar, isSeq, parseDocument } from 'yaml';

import type { Change } from './findings.ts';
import { spliceText } from './text-edits.ts';
import { deleteEntry, within, YAML_OUTPUT } from './yaml-delete.ts';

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
	let text = current;
	const flow: string[][] = [];
	for (const path of deletes) text = deleteEntry(file, text, path, kept, flow);
	for (const path of flow) text = deleteEntry(file, text, path, kept);
	if (writes.length === 0) return text;

	const doc: Document = parseDocument(text);
	// Документ с `---`, опустевший от удалений, держит null-скаляр: setIn в такой не пишет.
	const top = doc.contents;
	if (isScalar(top) && top.value === null) {
		const map = doc.createNode({});
		// yaml держит комментарии опустевшего документа на этом скаляре.
		map.commentBefore = [top.commentBefore, top.comment].filter(Boolean).join('\n') || null;
		doc.contents = map;
	}
	for (const c of writes) {
		// Ключ без значения на пути записи (был таким или опустел от удаления): setIn в такой не пишет.
		for (let depth = 1; depth < c.path.length; depth++) {
			const at = c.path.slice(0, depth);
			const node = doc.getIn(at, true);
			if (!isScalar(node) || node.value !== null) continue;
			const map = doc.createNode({});
			// Комментарий из строки ключа встаёт над записью, а не под ней.
			map.commentBefore = [node.commentBefore, node.comment].filter(Boolean).join('\n') || null;
			map.anchor = node.anchor;
			doc.setIn(at, map);
		}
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
