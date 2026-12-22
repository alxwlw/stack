import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { isSeq, parseDocument } from 'yaml';

import { applyChanges, renderChanges } from './apply.ts';
import type { Change } from './findings.ts';
import { repoDir } from './testkit.ts';

test('две записи одного каталога — один итог на файл, обе записи в нём, комментарий цел', () => {
	const ws = 'packages:\n  - packages/*\ncatalogs:\n  # из канона\n  dev:\n    oxlint: 1.70.0\n';
	const out = renderChanges(new Map([['pnpm-workspace.yaml', ws]]), [
		{
			file: 'pnpm-workspace.yaml',
			kind: 'yaml-set',
			path: ['catalogs', 'dev', 'oxlint'],
			value: '1.83.0',
		},
		{
			file: 'pnpm-workspace.yaml',
			kind: 'yaml-set',
			path: ['catalogs', 'dev', 'typescript'],
			value: '7.0.2',
		},
	]);
	expect([...out.keys()]).toEqual(['pnpm-workspace.yaml']);
	const text = out.get('pnpm-workspace.yaml') ?? '';
	expect(text).toContain('# из канона');
	expect(text).toContain('oxlint: 1.83.0');
	expect(text).toContain('typescript: 7.0.2');
});

test('разные виды правок одного файла — ошибка программы', () => {
	expect(() =>
		renderChanges(new Map(), [
			{ file: 'a', kind: 'write', content: 'x' },
			{ file: 'a', kind: 'json-set', path: ['k'], value: 'v' },
		]),
	).toThrow('conflicting changes for a');
});

test('две записи write в один файл — побеждает последняя', () => {
	const out = renderChanges(new Map(), [
		{ file: 'a', kind: 'write', content: 'первая' },
		{ file: 'a', kind: 'write', content: 'вторая' },
	]);
	expect(out.get('a')).toBe('вторая');
});

test('json-set подряд по одному файлу: обе правки в нём, отступы целы', () => {
	const out = renderChanges(new Map([['p.json', '{\n    "a": "1",\n    "b": "2"\n}\n']]), [
		{ file: 'p.json', kind: 'json-set', path: ['a'], value: 'x' },
		{ file: 'p.json', kind: 'json-set', path: ['b'], value: 'y' },
	]);
	expect(out.get('p.json')).toBe('{\n    "a": "x",\n    "b": "y"\n}\n');
});

const WS = 'packages:\n  - packages/*\n# из канона\ncatalogs:\n  dev:\n    a: 1.0.0\n';

test('applyChanges: write во вложенный путь создаёт каталоги, yaml-set правит файл из снимка', () => {
	const root = repoDir({ 'ws.yaml': WS });
	applyChanges(
		root,
		[{ file: '.moon/tasks/x.yml', kind: 'write', content: 'tasks: {}\n' }],
		new Map(),
	);
	expect(readFileSync(join(root, '.moon/tasks/x.yml'), 'utf8')).toBe('tasks: {}\n');
	applyChanges(
		root,
		[
			{ file: 'ws.yaml', kind: 'yaml-set', path: ['catalogs', 'dev', 'a'], value: '2.0.0' },
			{ file: 'ws.yaml', kind: 'yaml-set', path: ['catalogs', 'dev', 'b'], value: '3.0.0' },
		],
		new Map([['ws.yaml', WS]]),
	);
	expect(readFileSync(join(root, 'ws.yaml'), 'utf8')).toBe(
		'packages:\n  - packages/*\n# из канона\ncatalogs:\n  dev:\n    a: 2.0.0\n    b: 3.0.0\n',
	);
});

// Диск читает загрузчик, один раз: применитель правит то, что в снимке, а не то, что лежит сейчас.
test('applyChanges: текущее содержимое берётся из снимка, а не с диска', () => {
	const root = repoDir({ 'ws.yaml': 'disk: 1\n' });
	applyChanges(
		root,
		[{ file: 'ws.yaml', kind: 'yaml-set', path: ['snap'], value: '2' }],
		new Map([['ws.yaml', 'snapshot: 1\n']]),
	);
	expect(readFileSync(join(root, 'ws.yaml'), 'utf8')).toBe("snapshot: 1\nsnap: '2'\n");
});

test('applyChanges: файла нет в снимке — правка создаёт его', () => {
	const root = repoDir({});
	applyChanges(
		root,
		[{ file: 'p.json', kind: 'json-set', path: ['packageManager'], value: 'pnpm@1.0.0' }],
		new Map(),
	);
	expect(readFileSync(join(root, 'p.json'), 'utf8')).toBe('{"packageManager":"pnpm@1.0.0"}');
});

const W = 'pnpm-workspace.yaml';
const append = (value: string, path: string[] = ['list']): Change => ({
	file: W,
	kind: 'yaml-append',
	path,
	value,
});
const render = (current: string | undefined, changes: Change[]): string =>
	renderChanges(new Map([[W, current]]), changes).get(W) ?? '';
const js = (text: string) => parseDocument(text).toJS();

test.each<[string, string | undefined]>([
	['ключа нет', 'packages:\n  - packages/*\n'],
	['ключ без значения', 'packages:\n  - packages/*\nlist:\n'],
	['пустая последовательность', 'packages:\n  - packages/*\nlist: []\n'],
	['файл пуст', ''],
	['файла нет', undefined],
])('yaml-append: %s — последовательность создаётся, записи идут в порядке правок', (_, current) => {
	const out = render(current, [append('a@1'), append('@scope/b@2')]);
	expect(isSeq(parseDocument(out).get('list'))).toBe(true);
	expect(js(out)).toEqual({ ...js(current ?? ''), list: ['a@1', '@scope/b@2'] });
});

test('yaml-append: существующая последовательность — в конец; чужие записи, порядок и комментарии целы', () => {
	const current =
		'# шапка\nlist:\n  # про foo\n  - foo@1.0.0 # держим\n  - bar\n  # хвост\nnext: 1\n';
	const out = render(current, [append('a@1'), append('@scope/b@2')]);
	expect(js(out)).toEqual({ list: ['foo@1.0.0', 'bar', 'a@1', '@scope/b@2'], next: 1 });
	for (const comment of ['# шапка', '# про foo', '# держим', '# хвост']) {
		expect(out).toContain(comment);
	}
	// Как и ключи каталогов: scoped-имя в одинарных кавычках, иначе у потребителя краснеет oxfmt.
	expect(out).toContain("  - '@scope/b@2'\n");
});

test.each([
	['в строке ключа', 'list: # держим\nnext: 1\n', '# держим'],
	['под ключом', 'list:\n  # потом\nnext: 1\n', '# потом'],
])('yaml-append: ключ без значения — комментарий %s остаётся', (_, current, comment) => {
	const out = render(current, [append('a@1')]);
	expect(js(out)).toEqual({ list: ['a@1'], next: 1 });
	expect(out).toContain(comment);
});

test('yaml-append: нестроковые элементы последовательности остаются на месте', () => {
	const out = render('list:\n  - 5\n  - { a: b }\n  -\n', [append('a@1')]);
	expect(js(out).list).toEqual([5, { a: 'b' }, null, 'a@1']);
});

test('yaml-set и yaml-append одного файла совместимы, их взаимный порядок на итог не влияет', () => {
	const current = "catalogs:\n  dev:\n    x: 1.0.0\nlist:\n  - foo\n  - 'own@1'\n";
	const changes: Change[] = [
		{ file: W, kind: 'yaml-set', path: ['catalogs', 'dev', 'x'], value: '2.0.0' },
		{ file: W, kind: 'yaml-set', path: ['list', 1], value: 'own@1 || 2' },
		append('a@1'),
	];
	const out = render(current, changes);
	expect(js(out)).toEqual({
		catalogs: { dev: { x: '2.0.0' } },
		list: ['foo', 'own@1 || 2', 'a@1'],
	});
	expect(render(current, [...changes].reverse())).toBe(out);
});

test.each([
	['скаляр', 'list: foo\n'],
	['map', 'list: { a: b }\n'],
	['alias', 'shared: &shared\n  - a\nlist: *shared\n'],
])('yaml-append: по пути %s — ошибка с именем файла и ключа', (_, current) => {
	expect(() => render(current, [append('a@1')])).toThrow(
		'pnpm-workspace.yaml: list is not a sequence',
	);
});

test('yaml-append: вложенный путь — недостающие узлы создаются, в ошибке путь через точку', () => {
	expect(js(render('b: 1\n', [append('x', ['a', 'list'])]))).toEqual({ b: 1, a: { list: ['x'] } });
	expect(() => render('a:\n  list: 5\n', [append('x', ['a', 'list'])])).toThrow(
		'pnpm-workspace.yaml: a.list is not a sequence',
	);
});

test.each<[string, Change]>([
	['write', { file: W, kind: 'write', content: 'x' }],
	['json-set', { file: W, kind: 'json-set', path: ['k'], value: 'v' }],
])('yaml-append и %s одного файла — ошибка программы', (_, other) => {
	expect(() => render('', [append('a@1'), other])).toThrow(`conflicting changes for ${W}`);
	expect(() => render('', [other, append('a@1')])).toThrow(`conflicting changes for ${W}`);
});

test('две правки splice одного файла — обе в итоге, смещения не съезжают', () => {
	const out = renderChanges(new Map([['w.yml', 'a: 1\nb: 2\n']]), [
		{ file: 'w.yml', kind: 'splice', edits: [{ start: 3, end: 4, text: '100' }] },
		{ file: 'w.yml', kind: 'splice', edits: [{ start: 8, end: 9, text: '200' }] },
	]);
	expect(out.get('w.yml')).toBe('a: 100\nb: 200\n');
});

test('splice вместе с write одного файла — конфликт', () => {
	expect(() =>
		renderChanges(new Map([['w.yml', 'a: 1\n']]), [
			{ file: 'w.yml', kind: 'splice', edits: [{ start: 3, end: 4, text: '2' }] },
			{ file: 'w.yml', kind: 'write', content: 'x' },
		]),
	).toThrow('conflicting changes for w.yml');
});

test('пересечение двух splice одного файла — конфликт', () => {
	expect(() =>
		renderChanges(new Map([['w.yml', 'abc']]), [
			{ file: 'w.yml', kind: 'splice', edits: [{ start: 0, end: 2, text: 'x' }] },
			{ file: 'w.yml', kind: 'splice', edits: [{ start: 1, end: 3, text: 'y' }] },
		]),
	).toThrow('conflicting changes for w.yml');
});

test('splice файла, которого нет в снимке, — ошибка', () => {
	expect(() =>
		renderChanges(new Map(), [
			{ file: 'w.yml', kind: 'splice', edits: [{ start: 0, end: 0, text: 'x' }] },
		]),
	).toThrow('w.yml: splice needs the file');
});

const CATALOGS = [
	'catalogs:',
	'  # bundler',
	'  build:',
	'    # first',
	'    vite: 8.3.8',
	'    # second',
	'    yaml: 2.9.1',
	'  ui:',
	'    clsx: 2.1.1',
	'overrides:',
	'  a: 1',
	'',
].join('\n');
const drop = (...path: string[]): Change => ({ file: W, kind: 'yaml-delete', path });
const lines = (...rows: string[]) => `${rows.join('\n')}\n`;
const TAIL = ['  ui:', '    clsx: 2.1.1', 'overrides:', '  a: 1'];

test('yaml-delete: первая запись уходит со своим комментарием, у второй остаётся свой', () => {
	expect(render(CATALOGS, [drop('catalogs', 'build', 'vite')])).toBe(
		lines('catalogs:', '  # bundler', '  build:', '    # second', '    yaml: 2.9.1', ...TAIL),
	);
});

test('yaml-delete: вторая запись уходит со своим комментарием', () => {
	expect(render(CATALOGS, [drop('catalogs', 'build', 'yaml')])).toBe(
		lines('catalogs:', '  # bundler', '  build:', '    # first', '    vite: 8.3.8', ...TAIL),
	);
});

test('yaml-delete: опустевший каталог уходит с ключом и комментарием над ним', () => {
	const changes = [drop('catalogs', 'build', 'vite'), drop('catalogs', 'build', 'yaml')];
	expect(render(CATALOGS, changes)).toBe(lines('catalogs:', ...TAIL));
});

test('yaml-delete: опустел и верхний ключ', () => {
	const changes = [
		drop('catalogs', 'build', 'vite'),
		drop('catalogs', 'build', 'yaml'),
		drop('catalogs', 'ui', 'clsx'),
	];
	expect(render(CATALOGS, changes)).toBe(lines('overrides:', '  a: 1'));
});

const setReact: Change = {
	file: W,
	kind: 'yaml-set',
	path: ['catalogs', 'ui', 'react'],
	value: '19.3.1',
};

test.each<[string, Change[]]>([
	['удаление раньше записи', [drop('catalogs', 'ui', 'clsx'), setReact]],
	['запись раньше удаления', [setReact, drop('catalogs', 'ui', 'clsx')]],
])('yaml-delete: запись в тот же каталог не зависит от порядка правок — %s', (_, changes) => {
	expect(render(CATALOGS, changes)).toBe(
		lines(
			'catalogs:',
			'  # bundler',
			'  build:',
			'    # first',
			'    vite: 8.3.8',
			'    # second',
			'    yaml: 2.9.1',
			'  ui:',
			'    react: 19.3.1',
			'overrides:',
			'  a: 1',
		),
	);
});

test('yaml-delete: нет пути — текст прежний', () => {
	expect(render(CATALOGS, [drop('catalogs', 'none', 'x')])).toBe(CATALOGS);
});

test('yaml-delete вместе с json-set того же файла — конфликт', () => {
	const json: Change = { file: W, kind: 'json-set', path: ['k'], value: 'v' };
	expect(() => render(CATALOGS, [drop('catalogs', 'ui', 'clsx'), json])).toThrow(
		'conflicting changes for',
	);
});

// Правило «уходит с ключом» — про опустевшие от удаления: пустой с самого начала словарь чужой.
test('yaml-delete: пустой словарь, которого удаление не касалось, остаётся', () => {
	const current = lines('catalogs:', '  empty: {}', '  ui:', '    clsx: 2.1.1');
	const changes = [drop('catalogs', 'empty', 'x'), drop('catalogs', 'ui', 'clsx')];
	expect(render(current, changes)).toBe(lines('catalogs:', '  empty: {}'));
});

test('yaml-delete: пустая строка перед второй записью не остаётся под ключом после первой', () => {
	const current = lines('catalogs:', '  ui:', '    a: 1', '', '    b: 2');
	expect(render(current, [drop('catalogs', 'ui', 'a')])).toBe(
		lines('catalogs:', '  ui:', '    b: 2'),
	);
});

test('yaml-delete: удаление после всех записей — каталог не пересоздаётся и остаётся на месте', () => {
	const current = lines('catalogs:', '  # bundler', '  build:', '    vite: 8.3.8', ...TAIL);
	const set: Change = {
		file: W,
		kind: 'yaml-set',
		path: ['catalogs', 'build', 'yaml'],
		value: '2.9.1',
	};
	expect(render(current, [drop('catalogs', 'build', 'vite'), set])).toBe(
		lines('catalogs:', '  # bundler', '  build:', '    yaml: 2.9.1', ...TAIL),
	);
});

const del = (...paths: string[]) => paths.map((p) => drop(...p.split('.')));

test.each<[string, string[], string, string]>([
	[
		'комментарий в строке ключа остаётся',
		['catalog.a'],
		lines('catalog: # shared', '  # own', '  a: 1', '  b: 2'),
		lines('catalog: # shared', '  b: 2'),
	],
	[
		'комментарий в строке вложенного ключа остаётся',
		['catalogs.dev.a'],
		lines('catalogs:', '  dev: # tooling', '    a: 1', '    b: 2'),
		lines('catalogs:', '  dev: # tooling', '    b: 2'),
	],
	[
		'комментарий в строке ключа над опустевшим первым каталогом остаётся',
		['catalogs.dev.a'],
		lines('catalogs: # managed', '  dev:', '    a: 1', '  ui:', '    b: 2'),
		lines('catalogs: # managed', '  ui:', '    b: 2'),
	],
	[
		'заголовок через пустую строку над второй записью остаётся',
		['catalog.b'],
		lines('catalog:', '  a: 1', '  # ---- react ----', '', '  # about b', '  b: 2', '  c: 3'),
		lines('catalog:', '  a: 1', '  # ---- react ----', '', '  c: 3'),
	],
	[
		'заголовок без своего комментария у записи остаётся',
		['catalog.b'],
		lines('catalog:', '  a: 1', '  # ---- react ----', '', '  b: 2', '  c: 3'),
		lines('catalog:', '  a: 1', '  # ---- react ----', '', '  c: 3'),
	],
	[
		'заголовок через пустую строку над первой записью остаётся',
		['catalog.a'],
		lines('catalog:', '  # section', '', '  a: 1', '  b: 2'),
		lines('catalog:', '  # section', '', '  b: 2'),
	],
	[
		'заголовок над опустевшим каталогом остаётся',
		['catalogs.ui.clsx'],
		lines(
			'catalogs:',
			'  build:',
			'    vite: 1',
			'  # == ui section ==',
			'',
			'  # ui',
			'  ui:',
			'    clsx: 2',
		),
		lines('catalogs:', '  build:', '    vite: 1', '  # == ui section =='),
	],
	[
		'заголовок внутри опустевшего каталога остаётся на уровне его ключа',
		['catalogs.build.vite'],
		lines('catalogs:', '  build:', '    # section', '', '    vite: 1', '', '  ui:', '    a: 1'),
		lines('catalogs:', '  # section', '', '  ui:', '    a: 1'),
	],
	[
		'пустая строка между группами остаётся',
		['catalog.b'],
		lines('catalog:', '  a: 1', '', '  b: 2', '  c: 3'),
		lines('catalog:', '  a: 1', '', '  c: 3'),
	],
	[
		'пустая строка после удалённой остаётся',
		['catalog.b'],
		lines('catalog:', '  a: 1', '  b: 2', '', '  c: 3'),
		lines('catalog:', '  a: 1', '', '  c: 3'),
	],
	[
		'пустые строки с двух сторон сливаются в одну',
		['catalog.b'],
		lines('catalog:', '  a: 1', '', '  b: 2', '', '  c: 3'),
		lines('catalog:', '  a: 1', '', '  c: 3'),
	],
	[
		'последняя запись не копит пустые строки перед следующим ключом',
		['catalog.b'],
		lines('catalog:', '  a: 1', '', '  b: 2', '', 'next: 1'),
		lines('catalog:', '  a: 1', '', 'next: 1'),
	],
	[
		'последняя запись файла не оставляет пустую строку в конце',
		['catalog.b'],
		lines('catalog:', '  a: 1', '', '  b: 2'),
		lines('catalog:', '  a: 1'),
	],
	[
		'опустевший не первый каталог не уносит пустую строку после себя',
		['catalogs.build.vite'],
		lines('catalogs:', '  a:', '    x: 1', '  build:', '    vite: 1', '', '  ui:', '    y: 1'),
		lines('catalogs:', '  a:', '    x: 1', '', '  ui:', '    y: 1'),
	],
	[
		'многострочное значение уходит целиком, строки с решёткой внутри тоже',
		['a'],
		lines('a: |', '  text', '  # not a comment', 'b: 2'),
		lines('b: 2'),
	],
	[
		'словарь уходит по своему пути вместе с записями, чужой комментарий под ним остаётся',
		['catalogs.build'],
		lines('catalogs:', '  build:', '    vite: 1', '  # about ui', '  ui:', '    a: 1'),
		lines('catalogs:', '  # about ui', '  ui:', '    a: 1'),
	],
	[
		'не канонический текст вне записи не переписывается',
		['a.x'],
		lines('a:', '    x: 1', '    y:    2   # y', 'list:', '- z'),
		lines('a:', '    y:    2   # y', 'list:', '- z'),
	],
	[
		'пустые строки блочного значения уходят вместе с ним',
		['c.b'],
		lines('c:', '  a: 1', '  b: |+', '    t', '', '  d: 2'),
		lines('c:', '  a: 1', '  d: 2'),
	],
	['ключ flow-словаря без значения', ['a.y'], lines('a: { x: 1, y }'), lines('a: { x: 1 }')],
	['flow-запись после ключа без значения', ['a.y'], lines('a: { x, y: 1 }'), lines('a: { x }')],
	['явный ключ без значения', ['a'], lines('? a', 'b: 1'), lines('b: 1')],
	['путь идёт сквозь значение — текст прежний', ['a.x'], lines('a: 1'), lines('a: 1')],
	[
		'пустые строки вокруг записи верхнего уровня сливаются в одну',
		['b'],
		lines('a: 1', '', 'b: 2', '', 'c: 3'),
		lines('a: 1', '', 'c: 3'),
	],
	[
		'комментарий с большим отступом под удалённым словарём остаётся',
		['c.m'],
		lines('c:', '  m:', '    - 1', '    # deeper', '', '  d: 1'),
		lines('c:', '    # deeper', '', '  d: 1'),
	],
	[
		'комментарий под удалённым значением в строку остаётся',
		['a.b'],
		lines('a:', '  b: [1]', '    # deeper', '  d: 1'),
		lines('a:', '    # deeper', '  d: 1'),
	],
	['из flow-словаря', ['dev.a'], lines('dev: { a: 1, b: 2 }'), lines('dev: { b: 2 }')],
	[
		'flow-словарь опустел и ушёл с ключом',
		['dev.a', 'dev.b'],
		lines('dev: { a: 1, b: 2 }', 'next: 1'),
		lines('next: 1'),
	],
	['все записи файла', ['a'], lines('a: 1'), ''],
])('yaml-delete: %s', (_, paths, current, expected) => {
	expect(render(current, del(...paths))).toBe(expected);
});

const WORKSPACE = lines(
	'# Shared workspace settings.',
	'',
	'packages:',
	'  - packages/*',
	'',
	'catalogs: # managed',
	'  # Build tooling, bumped together.',
	'  build: # bundlers',
	'    # ---- core ----',
	'',
	'    # the bundler',
	'    alpha-bundler: 1.0.0',
	'    beta-plugin: 1.1.0 # pinned',
	'',
	'    # ---- extras ----',
	'',
	'    gamma-loader: 1.2.0',
	'    delta-loader: 1.3.0',
	'',
	'    # minifier',
	'    epsilon-min: 1.4.0',
	'',
	'  # == ui section ==',
	'',
	'  # components',
	'  ui:',
	'    zeta-ui: 2.0.0',
	'    eta-ui: 2.1.0',
	'',
	'  # test runners',
	'  test:',
	'    theta-test: 3.0.0',
	'',
	'overrides:',
	"  '@scope/iota': 4.0.0",
);

test('yaml-delete: workspace — первая, средняя, последняя запись и целый каталог за один прогон', () => {
	const out = render(
		WORKSPACE,
		del(
			'catalogs.build.alpha-bundler',
			'catalogs.build.gamma-loader',
			'catalogs.build.epsilon-min',
			'catalogs.ui.zeta-ui',
			'catalogs.ui.eta-ui',
		),
	);
	expect(out).toBe(
		lines(
			'# Shared workspace settings.',
			'',
			'packages:',
			'  - packages/*',
			'',
			'catalogs: # managed',
			'  # Build tooling, bumped together.',
			'  build: # bundlers',
			'    # ---- core ----',
			'',
			'    beta-plugin: 1.1.0 # pinned',
			'',
			'    # ---- extras ----',
			'',
			'    delta-loader: 1.3.0',
			'',
			'  # == ui section ==',
			'',
			'  # test runners',
			'  test:',
			'    theta-test: 3.0.0',
			'',
			'overrides:',
			"  '@scope/iota': 4.0.0",
		),
	);
});

// Канонический для yaml текст получается повторной записью того же значения; после удаления из него
// следующая такая запись ничего не меняет.
test('yaml-delete: после удаления из канонического текста запись того же значения его не меняет', () => {
	const same: Change = {
		file: W,
		kind: 'yaml-set',
		path: ['overrides', '@scope/iota'],
		value: '4.0.0',
	};
	const canonical = render(WORKSPACE, [same]);
	expect(render(canonical, [same])).toBe(canonical);
	const out = render(
		canonical,
		del(
			'catalogs.build.alpha-bundler',
			'catalogs.build.gamma-loader',
			'catalogs.build.epsilon-min',
			'catalogs.ui.zeta-ui',
			'catalogs.ui.eta-ui',
		),
	);
	expect(out).not.toContain('epsilon-min');
	expect(render(out, [same])).toBe(out);
});

test.each<[string, string, string]>([
	['первая', 'a', 'dev: { b: 2, c: 3 }'],
	['средняя', 'b', 'dev: { a: 1, c: 3 }'],
	['последняя', 'c', 'dev: { a: 1, b: 2 }'],
])('yaml-delete: flow-словарь, уходит %s запись', (_, name, expected) => {
	expect(render(lines('dev: { a: 1, b: 2, c: 3 }'), del(`dev.${name}`))).toBe(lines(expected));
});

test.each<[string, string[]]>([
	['по самому пути', ['a', 'x']],
	['глубже него', ['a']],
])('yaml-delete: запись в тот же файл %s удаления не выполняется', (_, path) => {
	const set: Change = { file: W, kind: 'yaml-set', path: ['a', 'x'], value: '2' };
	const other: Change = { file: W, kind: 'yaml-set', path: ['b'], value: '3' };
	expect(render(lines('a:', '  x: 1', '  y: 1'), [set, other, drop(...path)])).toBe(
		path.length > 1 ? lines('a:', '  y: 1', "b: '3'") : lines("b: '3'"),
	);
});

test('yaml-delete: комментарий в строке ключа опустевшего каталога переживает запись в него', () => {
	const set: Change = { file: W, kind: 'yaml-set', path: ['catalogs', 'dev', 'b'], value: '2' };
	const current = lines('catalogs:', '  dev: # tooling', '    a: 1');
	expect(render(current, [set, drop('catalogs', 'dev', 'a')])).toBe(
		lines('catalogs:', '  dev:', '    # tooling', "    b: '2'"),
	);
});

test('yaml-delete: опустевший flow-словарь с записью остаётся и принимает её', () => {
	const set: Change = { file: W, kind: 'yaml-set', path: ['dev', 'b'], value: '2' };
	expect(render(lines('dev: { a: 1 }'), [set, drop('dev', 'a')])).toBe(lines("dev: { b: '2' }"));
});

test('yaml-delete: комментарии строки ключа и под ней переживают запись в опустевший каталог', () => {
	const set: Change = { file: W, kind: 'yaml-set', path: ['dev', 'b'], value: '2' };
	const current = lines('dev: # key', '  # header', '', '  a: 1');
	expect(render(current, [set, drop('dev', 'a')])).toBe(
		lines('dev:', '  # key', '  # header', "  b: '2'"),
	);
});
