// Deleting a YAML entry: the lines of the entry are cut out of the source text. In the yaml tree the comment on the
// key line, a block separated by an empty line and the entry's own comment are one string, and deleting the node
// takes them all away.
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
// lineWidth: 0 — no wrapping: by default yaml cuts scalars longer than 80 columns in the
// whole document, and sync would rewrite lines unrelated to the catalogs.
export const YAML_OUTPUT = { singleQuote: true, lineWidth: 0 } as const;

const isBlank = (line: string | undefined) => line?.trim() === '';
const isComment = (line: string | undefined) => line?.trimStart().startsWith('#') === true;
const indentOf = (line: string) => line.length - line.trimStart().length;

// A node from parseDocument always has a range.
const rangeOf = (node: unknown) => (node as Node).range as [number, number, number];

// Whether an entry is on this path or deeper.
export const within = (path: string[], prefix: string[]) =>
	prefix.every((segment, i) => String(path[i]) === segment);

// The place of an entry: maps from the top one to its own with the pair index in each, and the entry's value.
interface Place {
	chain: { map: YAMLMap; index: number }[];
	node: unknown;
}

function find(doc: Document, path: readonly string[]): Place | undefined {
	const chain: Place['chain'] = [];
	let node: unknown = doc.contents;
	for (const segment of path) {
		if (!isMap(node)) return undefined;
		// String(key): for a scalar node this is its value.
		const index = node.items.findIndex(({ key }) => String(key) === segment);
		if (index < 0) return undefined;
		chain.push({ map: node, index });
		node = node.items[index]?.value;
	}
	return { chain, node };
}

// Only what the plan asks is deleted — a one-line version: for the rest one would have to find where
// the nested value ends, and an anchor is referred to from another place of the file, an alias points to one.
function isOneLineScalar(node: unknown, text: string): boolean {
	if (!isScalar(node) || node.value === null || node.anchor) return false;
	const [start, end] = rangeOf(node);
	return !text.slice(start, end).includes('\n');
}

// Why an entry is not deleted; undefined — it is. An anchor on a map or key on the path blocks as much as a value
// anchor: through an alias of the map the entry is visible elsewhere, and an emptied map leaves with its anchor.
function refusal({ chain, node }: Place, text: string): string | undefined {
	const anchored = chain.some(({ map, index }) => {
		const key = map.items[index]?.key;
		return map.anchor || (isScalar(key) && key.anchor);
	});
	if (anchored) return 'is under a YAML anchor';
	return isOneLineScalar(node, text) ? undefined : 'is not a one-line scalar without an anchor';
}

/** Whether deleteEntry deletes an entry of the document parsed from text: no entry or a refusal reason — false. */
export function deletable(doc: Document, text: string, path: readonly string[]): boolean {
	const place = find(doc, path);
	return place !== undefined && refusal(place, text) === undefined;
}

// Lines continuing a multi-line scalar: `#` in them is part of the value, not a comment.
function contentLines(doc: Document, lineOf: (offset: number) => number): Set<number> {
	const content = new Set<number>();
	visit(doc, (_, node) => {
		if (!isScalar(node)) return;
		const [start, end] = rangeOf(node);
		for (let line = lineOf(start) + 1; line <= lineOf(end - 1); line++) content.add(line);
	});
	return content;
}

// A map from kept does not leave with its key, even when emptied: it is still written into.
// With later given, a deletion from a flow map is only deferred into it: rewriting the file moves the comment
// from the key line, and lines can be cut only before that.
export function deleteEntry(
	file: string,
	text: string,
	path: string[],
	kept: string[][],
	later?: string[][],
): string {
	const doc = parseDocument(text);
	const place = find(doc, path);
	if (place === undefined) return text;
	const reason = refusal(place, text);
	if (reason !== undefined) throw new Error(`${file}: ${path.join('.')} ${reason}`);
	const { chain } = place;
	// A map emptied by the deletion leaves with its key — up to the top key of the file.
	let top = chain.length - 1;
	while (chain[top]?.map.items.length === 1) {
		const own = path.slice(0, top);
		if (top === 0 || kept.some((write) => within(write, own))) break;
		top--;
	}
	const { map, index } = chain[top] as (typeof chain)[number];
	// In a flow map an entry has no lines of its own: yaml removes the pair and rewrites the file.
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
	// Line ranges [first, last]: the key of each leaving level with its own comment.
	const ranges: [number, number][] = [];
	for (const level of chain.slice(top)) {
		const pair = level.map.items[level.index];
		const keyLine = lineOf(rangeOf(pair?.key)[0]);
		let first = keyLine;
		while (isComment(lines[first - 1]) && !content.has(first - 1)) first--;
		// The entry itself and an emptied flow map leave with their value; of a key above only the key line with its own
		// comment goes.
		const whole = !isMap(pair?.value) || pair.value.flow === true;
		const last = whole ? lineOf(rangeOf(pair?.value)[1] - 1) : keyLine;
		const previous = ranges.at(-1);
		if (previous && first <= previous[1] + 1) previous[1] = Math.max(previous[1], last);
		else ranges.push([first, last]);
		if (whole) break;
	}
	// Comments left from emptied maps move to the level of the topmost key.
	const [head, tail] = [ranges[0] as [number, number], ranges.at(-1) as [number, number]];
	const margin = ' '.repeat(indentOf(lines[lineOf(rangeOf(map.items[index]?.key)[0])] ?? ''));
	for (let i = head[1] + 1; i < tail[0]; i++) {
		if (isComment(lines[i])) lines[i] = margin + (lines[i] as string).trimStart();
	}
	for (const [first, last] of ranges.reverse()) {
		const indent = indentOf(lines[last] ?? '');
		lines.splice(first, last - first + 1);
		const above = lines[first - 1];
		// Empty lines on both sides do not add up, and under the parent's key an empty line is not needed.
		if (above === undefined || isBlank(above) || indentOf(above) < indent) {
			while (isBlank(lines[first])) lines.splice(first, 1);
		}
		// Lines above first have not shifted, so the content numbers are still correct for them.
		if (first !== lines.length) continue;
		while (isBlank(lines.at(-1)) && !content.has(lines.length - 1)) lines.pop();
	}
	return lines.map((line) => `${line}\n`).join('');
}
