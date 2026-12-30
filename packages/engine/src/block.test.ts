import { describe, expect, test } from 'bun:test';

import { blockFile, blockState, markerLines } from './block.ts';

const content = '## Style\n\n- Tabs.\n';
const BEGIN = '<!-- BEGIN:acme - written by `acme sync`, edits here are overwritten -->';
const END = '<!-- END:acme -->';
const BLOCK = `${BEGIN}\n\n## Style\n\n- Tabs.\n\n${END}`;

const state = (text: string) => blockState(text, content, 'acme');

// Полный текст после вставки или замены; повторное чтение обязано видеть свежий блок.
function nextOf(text: string, kind: 'absent' | 'differs'): string {
	const found = state(text);
	if (found.kind !== kind) throw new Error(`ждали ${kind}, получили ${found.kind}`);
	expect(state(found.next)).toStrictEqual({ kind: 'same' });
	return found.next;
}

test('файл из одного блока', () => {
	expect(blockFile(content, 'acme')).toBe(`${BLOCK}\n`);
	expect(state(blockFile(content, 'acme'))).toStrictEqual({ kind: 'same' });
});

test('пустые строки вокруг текста канона и его CRLF в блок не переходят', () => {
	expect(blockFile('\n\n## Style\r\n\r\n- Tabs.\r\n\r\n', 'acme')).toBe(`${BLOCK}\n`);
});

describe('блока нет: он встаёт в конец после пустой строки', () => {
	test.each([
		['пустой файл', '', `${BLOCK}\n`],
		['строка с переводом', '# A\n', `# A\n\n${BLOCK}\n`],
		['строка без перевода', '# A', `# A\n\n${BLOCK}\n`],
		['пустая строка в конце', '# A\n\n', `# A\n\n${BLOCK}\n`],
		['только перевод строки', '\n', `\n${BLOCK}\n`],
		['одинокий CR в конце', '# A\r', `# A\r\r\n\r\n${BLOCK.replaceAll('\n', '\r\n')}\r\n`],
		['только BOM', '\uFEFF', `\uFEFF${BLOCK}\n`],
	])('%s', (_name, text, next) => {
		expect(nextOf(text, 'absent')).toBe(next);
	});
});

describe('переводы строк блока — как первый перевод строки файла', () => {
	const crlf = BLOCK.replaceAll('\n', '\r\n');

	test.each([
		['с переводом в конце', '# A\r\n'],
		['с пустой строкой в конце', '# A\r\n\r\n'],
	])('CRLF, %s', (_name, text) => {
		expect(nextOf(text, 'absent')).toBe(`# A\r\n\r\n${crlf}\r\n`);
	});

	test('первым стоит LF — блок в LF, хотя дальше есть CRLF', () => {
		expect(nextOf('# A\nb\r\n', 'absent')).toBe(`# A\nb\r\n\n${BLOCK}\n`);
	});

	test('блок в LF внутри файла CRLF переписывается в CRLF', () => {
		expect(nextOf(`# A\r\n\r\n${BLOCK}\r\n`, 'differs')).toBe(`# A\r\n\r\n${crlf}\r\n`);
	});
});

describe('блок отличается: текст снаружи не меняется ни на байт', () => {
	const inside = BLOCK.replace('- Tabs.', '- Spaces.');
	const phrase = BLOCK.replace(BEGIN, '<!-- BEGIN:acme - old words -->');
	const bare = BLOCK.replace(BEGIN, '<!-- BEGIN:acme -->');

	test.each([
		['правка внутри блока', inside],
		['другой текст после имени', phrase],
		['метка без текста после имени', bare],
	])('%s', (_name, old) => {
		expect(nextOf(`# A\n\n${old}\n\ntail\n`, 'differs')).toBe(`# A\n\n${BLOCK}\n\ntail\n`);
	});

	test.each([
		['строка сразу за блоком', 'head\n', '\ntail\n'],
		['строка сразу за блоком, CRLF снаружи', 'head\n', '\r\ntail'],
		['файл кончается на END', 'head\n', ''],
		['блок в начале файла', '', '\n'],
		['BOM перед блоком', '\uFEFF', '\n'],
	])('%s', (_name, before, after) => {
		expect(nextOf(`${before}${inside}${after}`, 'differs')).toBe(`${before}${BLOCK}${after}`);
	});
});

describe('пробелы и табуляция после метки: блок найден и переписан чисто', () => {
	test.each([
		[
			'обе метки',
			`# A\n${BEGIN}  \n\n## Style\n\n- Tabs.\n\n${END}\t\ntail\n`,
			`# A\n${BLOCK}\ntail\n`,
		],
		['только END в конце файла', `# A\n${BLOCK} \t`, `# A\n${BLOCK}`],
		['только BEGIN', `${BLOCK.replace(BEGIN, `${BEGIN}\t `)}\n`, `${BLOCK}\n`],
	])('%s', (_name, text, next) => {
		expect(nextOf(text, 'differs')).toBe(next);
	});
});

test('BOM перед свежим блоком — не расхождение', () => {
	expect(state(`\uFEFF${BLOCK}\n`)).toStrictEqual({ kind: 'same' });
});

describe('не метка этого канона: блока нет', () => {
	test.each([
		['в строке после текста', `see ${BEGIN}\nsee ${END}\n`],
		['текст после метки', `${BEGIN} x\n${END} x\n`],
		['в обратных кавычках', `\`<!-- BEGIN:acme x -->\`\n\`${END}\`\n`],
		['с отступом', `  ${BEGIN}\n\t${END}\n`],
		['команда длиннее', '<!-- BEGIN:acme-two x -->\n<!-- END:acme-two -->\n'],
		['команда короче', '<!-- BEGIN:ac x -->\n<!-- END:ac -->\n'],
	])('%s', (_name, text) => {
		expect(nextOf(text, 'absent')).toBe(`${text}\n${BLOCK}\n`);
	});
});

test('имя команды читается буквально, не как шаблон', () => {
	const other = blockFile(content, 'axb');
	expect(blockState(other, content, 'a.b').kind).toBe('absent');
	const own = blockFile(content, 'a+b(');
	expect(blockState(own, content, 'a+b(')).toStrictEqual({ kind: 'same' });
});

describe('сломанные метки', () => {
	test.each([
		['только BEGIN', `${BEGIN}\ntext\n`, 'the BEGIN marker has no END marker'],
		['только END', `text\n${END}\n`, 'the END marker has no BEGIN marker'],
		['END раньше BEGIN', `${END}\n${BEGIN}\n`, 'the END marker comes before the BEGIN marker'],
		['два блока', `${BLOCK}\n\n${BLOCK}\n`, 'there are 2 canon blocks'],
		['лишний BEGIN', `${BEGIN}\n${BLOCK}\n`, 'there are 2 canon blocks'],
		['лишние END', `${BLOCK}\n${END}\n${END}\n`, 'there are 3 canon blocks'],
	])('%s', (_name, text, problem) => {
		expect(state(text)).toStrictEqual({ kind: 'broken', problem });
	});
});

describe('markerLines: строки, которых не должно быть в тексте канона', () => {
	test('метки любой команды', () => {
		expect(markerLines('a\n<!-- BEGIN:x y -->\n<!-- END:x -->\n')).toStrictEqual([
			'<!-- BEGIN:x y -->',
			'<!-- END:x -->',
		]);
	});

	test('пробелы и табуляция после метки', () => {
		expect(markerLines('<!-- BEGIN:x -->  \n<!-- END:x -->\t\n')).toStrictEqual([
			'<!-- BEGIN:x -->  ',
			'<!-- END:x -->\t',
		]);
	});

	test('CRLF, BOM и метка без текста после имени', () => {
		expect(markerLines('\uFEFF<!-- BEGIN:acme-two -->\r\nb\r\n<!-- END:ac -->')).toStrictEqual([
			'<!-- BEGIN:acme-two -->',
			'<!-- END:ac -->',
		]);
	});

	test('обычный текст, метка в кавычках, с отступом и в строке — не метки', () => {
		const text = `${content}\`${END}\`\n  ${END}\nsee ${BEGIN}\n${END} x\n<!-- note -->\n`;
		expect(markerLines(text)).toStrictEqual([]);
	});
});
