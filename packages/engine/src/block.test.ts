import { describe, expect, test } from 'bun:test';

import { blockFile, blockState, markerLines } from './block.ts';

const content = '## Style\n\n- Tabs.\n';
const BEGIN = '<!-- BEGIN:acme - written by `acme sync`, edits here are overwritten -->';
const END = '<!-- END:acme -->';
const BLOCK = `${BEGIN}\n\n## Style\n\n- Tabs.\n\n${END}`;

const state = (text: string) => blockState(text, content, 'acme');

// The full text after insertion or replacement; reading it again must see a fresh block.
function nextOf(text: string, kind: 'absent' | 'differs'): string {
	const found = state(text);
	if (found.kind !== kind) throw new Error(`expected ${kind}, got ${found.kind}`);
	expect(state(found.next)).toStrictEqual({ kind: 'same' });
	return found.next;
}

test('a file of one block', () => {
	expect(blockFile(content, 'acme')).toBe(`${BLOCK}\n`);
	expect(state(blockFile(content, 'acme'))).toStrictEqual({ kind: 'same' });
});

test('blank lines around the canon text and its CRLF do not go into the block', () => {
	expect(blockFile('\n\n## Style\r\n\r\n- Tabs.\r\n\r\n', 'acme')).toBe(`${BLOCK}\n`);
});

describe('no block: it goes to the end after a blank line', () => {
	test.each([
		['an empty file', '', `${BLOCK}\n`],
		['a line with a newline', '# A\n', `# A\n\n${BLOCK}\n`],
		['a line without a newline', '# A', `# A\n\n${BLOCK}\n`],
		['a blank line at the end', '# A\n\n', `# A\n\n${BLOCK}\n`],
		['only a newline', '\n', `\n${BLOCK}\n`],
		['a lone CR at the end', '# A\r', `# A\r\r\n\r\n${BLOCK.replaceAll('\n', '\r\n')}\r\n`],
		['only a BOM', '\uFEFF', `\uFEFF${BLOCK}\n`],
	])('%s', (_name, text, next) => {
		expect(nextOf(text, 'absent')).toBe(next);
	});
});

describe('block line endings follow the first line ending of the file', () => {
	const crlf = BLOCK.replaceAll('\n', '\r\n');

	test.each([
		['with a newline at the end', '# A\r\n'],
		['with a blank line at the end', '# A\r\n\r\n'],
	])('CRLF, %s', (_name, text) => {
		expect(nextOf(text, 'absent')).toBe(`# A\r\n\r\n${crlf}\r\n`);
	});

	test('LF comes first: the block is in LF, though CRLF follows', () => {
		expect(nextOf('# A\nb\r\n', 'absent')).toBe(`# A\nb\r\n\n${BLOCK}\n`);
	});

	test('an LF block inside a CRLF file is rewritten in CRLF', () => {
		expect(nextOf(`# A\r\n\r\n${BLOCK}\r\n`, 'differs')).toBe(`# A\r\n\r\n${crlf}\r\n`);
	});
});

describe('the block differs: the text outside does not change by a byte', () => {
	const inside = BLOCK.replace('- Tabs.', '- Spaces.');
	const phrase = BLOCK.replace(BEGIN, '<!-- BEGIN:acme - old words -->');
	const bare = BLOCK.replace(BEGIN, '<!-- BEGIN:acme -->');

	test.each([
		['an edit inside the block', inside],
		['other text after the name', phrase],
		['a marker with no text after the name', bare],
	])('%s', (_name, old) => {
		expect(nextOf(`# A\n\n${old}\n\ntail\n`, 'differs')).toBe(`# A\n\n${BLOCK}\n\ntail\n`);
	});

	test.each([
		['a line right after the block', 'head\n', '\ntail\n'],
		['a line right after the block, CRLF outside', 'head\n', '\r\ntail'],
		['the file ends at END', 'head\n', ''],
		['the block at the start of the file', '', '\n'],
		['a BOM before the block', '\uFEFF', '\n'],
	])('%s', (_name, before, after) => {
		expect(nextOf(`${before}${inside}${after}`, 'differs')).toBe(`${before}${BLOCK}${after}`);
	});
});

describe('spaces and tabs after a marker: the block is found and rewritten cleanly', () => {
	test.each([
		[
			'both markers',
			`# A\n${BEGIN}  \n\n## Style\n\n- Tabs.\n\n${END}\t\ntail\n`,
			`# A\n${BLOCK}\ntail\n`,
		],
		['only END at the end of the file', `# A\n${BLOCK} \t`, `# A\n${BLOCK}`],
		['only BEGIN', `${BLOCK.replace(BEGIN, `${BEGIN}\t `)}\n`, `${BLOCK}\n`],
	])('%s', (_name, text, next) => {
		expect(nextOf(text, 'differs')).toBe(next);
	});
});

test('a BOM before a fresh block is not a difference', () => {
	expect(state(`\uFEFF${BLOCK}\n`)).toStrictEqual({ kind: 'same' });
});

describe('not a marker of this canon: there is no block', () => {
	test.each([
		['on a line after text', `see ${BEGIN}\nsee ${END}\n`],
		['text after the marker', `${BEGIN} x\n${END} x\n`],
		['in backticks', `\`<!-- BEGIN:acme x -->\`\n\`${END}\`\n`],
		['indented', `  ${BEGIN}\n\t${END}\n`],
		['a longer command', '<!-- BEGIN:acme-two x -->\n<!-- END:acme-two -->\n'],
		['a shorter command', '<!-- BEGIN:ac x -->\n<!-- END:ac -->\n'],
	])('%s', (_name, text) => {
		expect(nextOf(text, 'absent')).toBe(`${text}\n${BLOCK}\n`);
	});
});

test('the command name is read literally, not as a pattern', () => {
	const other = blockFile(content, 'axb');
	expect(blockState(other, content, 'a.b').kind).toBe('absent');
	const own = blockFile(content, 'a+b(');
	expect(blockState(own, content, 'a+b(')).toStrictEqual({ kind: 'same' });
});

describe('broken markers', () => {
	test.each([
		['only BEGIN', `${BEGIN}\ntext\n`, 'the BEGIN marker has no END marker'],
		['only END', `text\n${END}\n`, 'the END marker has no BEGIN marker'],
		['END before BEGIN', `${END}\n${BEGIN}\n`, 'the END marker comes before the BEGIN marker'],
		['two blocks', `${BLOCK}\n\n${BLOCK}\n`, 'there are 2 canon blocks'],
		['an extra BEGIN', `${BEGIN}\n${BLOCK}\n`, 'there are 2 canon blocks'],
		['extra ENDs', `${BLOCK}\n${END}\n${END}\n`, 'there are 3 canon blocks'],
	])('%s', (_name, text, problem) => {
		expect(state(text)).toStrictEqual({ kind: 'broken', problem });
	});
});

describe('markerLines: lines that must not be in the canon text', () => {
	test('markers of any command', () => {
		expect(markerLines('a\n<!-- BEGIN:x y -->\n<!-- END:x -->\n')).toStrictEqual([
			'<!-- BEGIN:x y -->',
			'<!-- END:x -->',
		]);
	});

	test('spaces and tabs after a marker', () => {
		expect(markerLines('<!-- BEGIN:x -->  \n<!-- END:x -->\t\n')).toStrictEqual([
			'<!-- BEGIN:x -->  ',
			'<!-- END:x -->\t',
		]);
	});

	test('CRLF, BOM and a marker with no text after the name', () => {
		expect(markerLines('\uFEFF<!-- BEGIN:acme-two -->\r\nb\r\n<!-- END:ac -->')).toStrictEqual([
			'<!-- BEGIN:acme-two -->',
			'<!-- END:ac -->',
		]);
	});

	test('plain text and a marker in backticks, indented or inside a line are not markers', () => {
		const text = `${content}\`${END}\`\n  ${END}\nsee ${BEGIN}\n${END} x\n<!-- note -->\n`;
		expect(markerLines(text)).toStrictEqual([]);
	});
});
