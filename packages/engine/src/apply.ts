import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { applyEdits, modify } from 'jsonc-parser';
import { type Document, isScalar, isSeq, parseDocument } from 'yaml';

import type { Change } from './findings.ts';
import { spliceText } from './text-edits.ts';
import { deleteEntry, within, YAML_OUTPUT } from './yaml-delete.ts';

// Deletions work on the source text, writes come after them and go through yaml: it moves a comment from the line
// of a key to a line of its own, and a deletion that followed would take it for the entry's comment. The result is the
// same as with the order "writes, then deletions": a write under a deleted path is not performed.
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
	// A document with `---` emptied by the deletions holds a null scalar: setIn does not write into one.
	const top = doc.contents;
	if (isScalar(top) && top.value === null) {
		const map = doc.createNode({});
		// yaml keeps the comments of an emptied document on this scalar.
		map.commentBefore = [top.commentBefore, top.comment].filter(Boolean).join('\n') || null;
		doc.contents = map;
	}
	for (const c of writes) {
		// A key without a value on the write path (it was so or was emptied by a deletion): setIn does not write into one.
		for (let depth = 1; depth < c.path.length; depth++) {
			const at = c.path.slice(0, depth);
			const node = doc.getIn(at, true);
			if (!isScalar(node) || node.value !== null) continue;
			const map = doc.createNode({});
			// The comment from the key's line goes above the entry, not below it.
			map.commentBefore = [node.commentBefore, node.comment].filter(Boolean).join('\n') || null;
			map.anchor = node.anchor;
			doc.setIn(at, map);
		}
		// setIn creates the missing nodes and does not touch the neighbours or their comments.
		if (c.kind === 'yaml-set') doc.setIn(c.path, c.value);
		else {
			const node = doc.getIn(c.path, true);
			if (isSeq(node)) node.add(doc.createNode(c.value));
			else if (node === undefined || (isScalar(node) && node.value === null)) {
				// yaml keeps the comments of an empty key on the null scalar: move them to the new sequence.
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
	// A file's list is never empty: renderChanges groups the changes.
	const first = changes[0] as Change;
	// Compatibility by file format: yaml-set, yaml-append and yaml-delete are one format.
	const format = (c: Change) =>
		c.kind === 'yaml-append' || c.kind === 'yaml-delete' ? 'yaml-set' : c.kind;
	if (changes.some((c) => format(c) !== format(first))) {
		throw new Error(`conflicting changes for ${file}`);
	}
	if (first.kind === 'write') {
		// Several writes to one file: the last one wins (checkManifest in canon.ts rejects a duplicate dest).
		let content = '';
		for (const c of changes) if (c.kind === 'write') content = c.content;
		return content;
	}
	if (first.kind === 'splice') {
		if (current === undefined) throw new Error(`${file}: splice needs the file`);
		// The splice edits of different findings of one file are one list of offsets into the source text.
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
		// modify+applyEdits changes only the value of the field: indentation and key order stay.
		if (c.kind === 'json-set') text = applyEdits(text, modify(text, c.path, c.value, {}));
	}
	return text;
}

// The pure part: current content (undefined — no file) + changes → one result per file.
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

// The current content comes from the repository snapshot (no key — no file), the disk is not read;
// at most one write per file.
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
