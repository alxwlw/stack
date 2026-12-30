// The canon block: text between two HTML comment markers inside a file the repository owns. The module is pure text
// work: the canon owns the lines from BEGIN to END, every byte outside them stays as it is.

export type BlockState =
	| { kind: 'same' }
	| { kind: 'absent'; next: string }
	| { kind: 'differs'; next: string }
	| { kind: 'broken'; problem: string };

const BOM = '\uFEFF';

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A marker is a whole line starting in the first column. The words after the command name of BEGIN are free: a block
// with old words is still found, and the comparison of the whole block brings them up to date. Blanks after `-->`
// do not hide a marker: they are a difference the rewrite removes.
const beginLine = (name: string): RegExp => new RegExp(`^<!-- BEGIN:${name}(?: .*)? -->[ \t]*$`);
const endLine = (name: string): RegExp => new RegExp(`^<!-- END:${name} -->[ \t]*$`);

interface Line {
	readonly text: string;
	readonly start: number;
}

/** Lines without their line breaks, with offsets in the source; a BOM is not a part of the first line. */
function linesOf(text: string): Line[] {
	let start = text.startsWith(BOM) ? BOM.length : 0;
	return text
		.slice(start)
		.split('\n')
		.map((raw) => {
			const line = { text: raw.endsWith('\r') ? raw.slice(0, -1) : raw, start };
			start += raw.length + 1;
			return line;
		});
}

/** The line break of the block: the first one of the file. A lone CR at the end joins the LF added after it. */
function lineBreak(text: string): string {
	return /\r?\n/.exec(text)?.[0] ?? (text.endsWith('\r') ? '\r\n' : '\n');
}

function renderBlock(content: string, command: string, eol: string): string {
	const begin = `<!-- BEGIN:${command} - written by \`${command} sync\`, edits here are overwritten -->`;
	const body = content.trim().split(/\r?\n/);
	return [begin, '', ...body, '', `<!-- END:${command} -->`].join(eol);
}

/** The text with the block appended after one empty line. */
function appended(text: string, block: string, eol: string): string {
	const body = text.startsWith(BOM) ? text.slice(BOM.length) : text;
	let gap = eol + eol;
	if (body === '' || /(?:^|\n)\r?\n$/.test(body)) gap = '';
	else if (body.endsWith('\n')) gap = eol;
	return `${text}${gap}${block}${eol}`;
}

/** The state of the canon block in the text of a file; `next` is the whole text with the block in place. */
export function blockState(text: string, content: string, command: string): BlockState {
	const name = escapeRegExp(command);
	const lines = linesOf(text);
	const beginPattern = beginLine(name);
	const endPattern = endLine(name);
	const begins = lines.filter((line) => beginPattern.test(line.text));
	const ends = lines.filter((line) => endPattern.test(line.text));
	const count = Math.max(begins.length, ends.length);
	if (count > 1) return { kind: 'broken', problem: `there are ${count} canon blocks` };

	const eol = lineBreak(text);
	const block = renderBlock(content, command, eol);
	const begin = begins[0];
	const end = ends[0];
	if (begin === undefined) {
		return end === undefined
			? { kind: 'absent', next: appended(text, block, eol) }
			: { kind: 'broken', problem: 'the END marker has no BEGIN marker' };
	}
	if (end === undefined) return { kind: 'broken', problem: 'the BEGIN marker has no END marker' };
	if (end.start < begin.start) {
		return { kind: 'broken', problem: 'the END marker comes before the BEGIN marker' };
	}

	const stop = end.start + end.text.length;
	if (text.slice(begin.start, stop) === block) return { kind: 'same' };
	return { kind: 'differs', next: text.slice(0, begin.start) + block + text.slice(stop) };
}

/** The text of a file that holds nothing but the block. */
export function blockFile(content: string, command: string): string {
	return appended('', renderBlock(content, command, '\n'), '\n');
}

/** Lines of a canon source that read as a marker of any command; a source must have none. */
export function markerLines(content: string): string[] {
	const patterns = [beginLine(String.raw`\S+`), endLine(String.raw`\S+`)];
	return linesOf(content)
		.map((line) => line.text)
		.filter((text) => patterns.some((pattern) => pattern.test(text)));
}
