import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import { expect, test } from 'bun:test';

import { ROOT } from '../packages/engine/src/testkit.ts';

// Сторож ссылок: относительная ссылка документа репозитория ведёт на существующий файл, а её якорь — на заголовок.
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

const markdownIn = (dir: string): string[] =>
	readdirSync(join(ROOT, dir))
		.filter((name) => name.endsWith('.md'))
		.map((name) => `${dir}/${name}`);

const documents = (): string[] => [
	'README.md',
	'GLOSSARY.md',
	...markdownIn('docs'),
	...readdirSync(join(ROOT, 'packages'))
		.map((pkg) => `packages/${pkg}/README.md`)
		.filter((file) => existsSync(join(ROOT, file))),
];

// Строки вне блоков кода: в блоке нет ни заголовков, ни ссылок.
function prose(text: string): string[] {
	let fence: string | undefined;
	return text.split('\n').filter((line) => {
		const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence === undefined) {
			fence = mark;
			return mark === undefined;
		}
		if (mark?.startsWith(fence) === true) fence = undefined;
		return false;
	});
}

// Правило GitHub: нижний регистр, пробелы → `-`, знаки кроме `-` и `_` убраны, повтор получает `-1`, `-2`, …
function anchors(text: string): Set<string> {
	const found = new Set<string>();
	const seen = new Map<string, number>();
	for (const line of prose(text)) {
		const heading = /^#{1,6}\s+(.*?)\s*$/.exec(line)?.[1];
		if (heading === undefined) continue;
		const slug = heading
			.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
			.toLowerCase()
			.replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, '')
			.replaceAll(' ', '-');
		const repeat = seen.get(slug) ?? 0;
		seen.set(slug, repeat + 1);
		found.add(repeat === 0 ? slug : `${slug}-${repeat}`);
	}
	return found;
}

// Адреса ссылок без схемы; `[…](…)` внутри кода в строке — не ссылка. Код в строке не выходит за абзац: одинокий
// обратный апостроф иначе сошёлся бы с обратным апострофом дальше и спрятал ссылки между ними. Пункт списка — тоже
// граница абзаца: в плотном списке пустых строк между пунктами нет.
const links = (text: string): string[] =>
	prose(text)
		.join('\n')
		.split(/\n\s*\n|\n(?=\s*(?:[-*+]|\d+[.)])\s)/)
		.flatMap((block) => [
			...block.replace(/(`+)(?:(?!\1)[\s\S])+?\1/g, 'code').matchAll(/\]\(([^)\s]+)[^)]*\)/g),
		])
		.map((match) => match[1] ?? '')
		.filter((url) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url));

// Почему ссылка не ведёт никуда; undefined — ведёт.
function broken(document: string, url: string): string | undefined {
	const [path = '', anchor] = url.split('#');
	const target = path === '' ? document : relative(ROOT, join(ROOT, dirname(document), path));
	if (target.startsWith('..') || !existsSync(join(ROOT, target))) return 'нет файла';
	if (anchor === undefined) return undefined;
	const isFile = statSync(join(ROOT, target)).isFile();
	return isFile && anchors(read(target)).has(anchor) ? undefined : 'нет заголовка';
}

test('относительная ссылка документа ведёт на файл репозитория, а её якорь — на заголовок', () => {
	const checked = documents().flatMap((document) =>
		links(read(document)).map((url) => ({ document, url })),
	);
	// Сторож не должен молча опустеть: документы и из корня, и из пакетов, ссылки есть и в корне, и в docs.
	expect(documents()).toContain('GLOSSARY.md');
	expect(documents()).toContain('packages/engine/README.md');
	expect(checked).toContainEqual({ document: 'README.md', url: 'docs/release.md' });
	expect(checked).toContainEqual({ document: 'docs/release.md', url: '../GLOSSARY.md' });
	expect(
		checked.flatMap(({ document, url }) => {
			const why = broken(document, url);
			return why === undefined ? [] : [`${document}: ${url} — ${why}`];
		}),
	).toStrictEqual([]);
});

test('`docs/cli.md` есть и называет все разделы', () => {
	const sections = prose(read('docs/cli.md')).filter((line) => line.startsWith('## '));
	expect(sections).toStrictEqual([
		'## Commands',
		'## The config file',
		'## Files and seeds',
		'## Catalogs',
		'## Copies of pins',
		'## Check',
		'## Sync pull request',
		'## Exceptions',
	]);
});

test('`docs/rules.md` есть и называет все разделы', () => {
	const sections = prose(read('docs/rules.md')).filter((line) => /^###? /.test(line));
	expect(sections).toStrictEqual([
		'## Peer dependencies',
		'## Repo rules',
		'## Guardrails',
		'### Inputs',
		'### Versions and binaries',
		'### What the repository provides',
		'### Commits of a pull request',
		'### Secrets in the output and holding a finding',
		'### The threshold',
		'### Findings and notes',
		'### Running the tools by hand',
		'### Workflow hygiene',
	]);
});

test('`docs/workflows.md` есть и называет все разделы', () => {
	const sections = prose(read('docs/workflows.md')).filter((line) => line.startsWith('## '));
	expect(sections).toStrictEqual([
		'## Another canon',
		'## Setup action',
		'## Check',
		'## Gates',
		'## Service containers',
		'## Sync and rollout',
		'## Renovate',
		'## Post-sync on Renovate branches',
		'## Variables and secrets',
		'## History in pull requests',
		'## Secret scanning',
	]);
});

test('якорь и ссылку сторож читает так же, как GitHub', () => {
	const text = [
		'## The `.a_b` file, again: yes-no',
		'## Twice',
		'## Twice',
		'## [Linked](x.md) title',
		'```md',
		'## Inside a block',
		'[inside](gone.md)',
		'```',
		// Блок из четырёх обратных апострофов строка из трёх не закрывает.
		'````md',
		'```',
		'[nested](gone.md)',
		'````',
		'`[code](gone.md)` [kept](a.md#b "title") [web](https://example.test/x)',
	].join('\n');
	expect([...anchors(text)]).toStrictEqual([
		'the-a_b-file-again-yes-no',
		'twice',
		'twice-1',
		'linked-title',
	]);
	expect(links(text)).toStrictEqual(['x.md', 'a.md#b']);
});

test('одинокий обратный апостроф не прячет ссылки следующего абзаца', () => {
	const text = ['A lone ` mark.', '', '[x](gone.md) and `code`.'].join('\n');
	expect(links(text)).toStrictEqual(['gone.md']);
});

test('одинокий обратный апостроф не прячет ссылки следующего пункта плотного списка', () => {
	for (const mark of ['-', '*', '+', '1.', '2)']) {
		const text = [`${mark} a lone \` tick`, `${mark} [x](gone.md) and \`code\``].join('\n');
		expect(links(text)).toStrictEqual(['gone.md']);
	}
});

test('сторож отличает файл вне репозитория, пропавший файл и пропавший заголовок', () => {
	expect(broken('README.md', 'gone.md')).toBe('нет файла');
	// Каталог над репозиторием есть на диске, но файлом репозитория не является.
	expect(broken('README.md', '..')).toBe('нет файла');
	expect(broken('docs/release.md', '../packages#x')).toBe('нет заголовка');
	expect(broken('docs/release.md', '#no-such')).toBe('нет заголовка');
	expect(broken('docs/release.md', '#a-new-major')).toBeUndefined();
});
