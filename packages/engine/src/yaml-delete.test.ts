import { expect, test } from 'bun:test';
import { parseDocument } from 'yaml';

import { renderChanges } from './apply.ts';
import type { Change } from './findings.ts';
import { deletable } from './yaml-delete.ts';

const W = 'pnpm-workspace.yaml';
const render = (current: string | undefined, changes: Change[]): string =>
	renderChanges(new Map([[W, current]]), changes).get(W) ?? '';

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
		'не канонический текст вне записи не переписывается',
		['a.x'],
		lines('a:', '    x: 1', '    y:    2   # y', 'list:', '- z'),
		lines('a:', '    y:    2   # y', 'list:', '- z'),
	],
	['путь идёт сквозь значение — текст прежний', ['a.x'], lines('a: 1'), lines('a: 1')],
	[
		'пустые строки вокруг записи верхнего уровня сливаются в одну',
		['b'],
		lines('a: 1', '', 'b: 2', '', 'c: 3'),
		lines('a: 1', '', 'c: 3'),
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

test('yaml-delete: запись по удаляемому пути не выполняется, остальные записи файла — да', () => {
	const set: Change = { file: W, kind: 'yaml-set', path: ['a', 'x'], value: '2' };
	const other: Change = { file: W, kind: 'yaml-set', path: ['b'], value: '3' };
	expect(render(lines('a:', '  x: 1', '  y: 1'), [set, other, drop('a', 'x')])).toBe(
		lines('a:', '  y: 1', "b: '3'"),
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

test.each<[string, string[], string]>([
	['словарь', ['catalogs', 'dev'], lines('catalogs:', '  dev:', '    a: 1')],
	['flow-словарь', ['a'], lines('a: { x: 1 }')],
	['последовательность', ['a'], lines('a:', '  - 1')],
	['flow-последовательность', ['a'], lines('a: [1]')],
	['блочный скаляр', ['a'], lines('a: |', '  text')],
	['свёрнутый скаляр', ['a'], lines('a: >', '  text')],
	['строка в кавычках на две строки', ['a'], lines("a: 'one", "  two'")],
	['скаляр без кавычек на две строки', ['a'], lines('a: one', '  two')],
	['пустое значение', ['a'], lines('a:', 'b: 1')],
	['значение null', ['a'], lines('a: ~')],
	['ключ без значения во flow-словаре', ['a', 'y'], lines('a: { x: 1, y }')],
	['явный ключ без значения', ['a'], lines('? a', 'b: 1')],
	['значение с якорем', ['a'], lines('a: &v 1', 'b: *v')],
	['ссылка', ['b'], lines('a: &v 1', 'b: *v')],
])('yaml-delete: %s не удаляется — ошибка с файлом и путём', (_, path, current) => {
	expect(() => render(current, [drop(...path)])).toThrow(
		`pnpm-workspace.yaml: ${path.join('.')} is not a one-line scalar without an anchor`,
	);
	expect(deletable(parseDocument(current), current, path)).toBe(false);
});

test.each<[string, string[], string]>([
	['словарь записи с якорем', ['c', 'dev', 'a'], lines('c:', '  dev: &d', '    a: 1', 'x: *d')],
	['flow-словарь записи с якорем', ['c', 'a'], lines('c: &d { a: 1, b: 2 }', 'x: *d')],
	['словарь выше с якорем', ['c', 'dev', 'a'], lines('c: &d', '  dev:', '    a: 1', 'x: *d')],
	['ключ записи с якорем', ['c', 'a'], lines('c:', '  &k a: 1', '  b: 2', 'x: *k')],
	['ключ словаря с якорем', ['c', 'a'], lines('&k c:', '  a: 1', 'x: *k')],
])('yaml-delete: %s не удаляется — ошибка с файлом и путём', (_, path, current) => {
	expect(() => render(current, [drop(...path)])).toThrow(
		`pnpm-workspace.yaml: ${path.join('.')} is under a YAML anchor`,
	);
	expect(deletable(parseDocument(current), current, path)).toBe(false);
});

test('deletable: версия в одну строку — да, записи нет или словарь под ссылкой — нет', () => {
	const current = lines('own: &d', '  a: 1', 'c:', '  b: 1 # note', "  'x': '2'", 'dev: *d');
	const at = (...path: string[]) => deletable(parseDocument(current), current, path);
	expect([at('c', 'b'), at('c', 'x')]).toStrictEqual([true, true]);
	expect([at('c', 'none'), at('none', 'b'), at('c', 'b', 'deep')]).toStrictEqual([
		false,
		false,
		false,
	]);
	expect(at('dev', 'a')).toBe(false);
});

test.each<[string, string, string, string]>([
	[
		'строки с решёткой в блочном значении соседа остаются',
		'b',
		lines('a: |', '  text', '  # part of the value', 'b: 2'),
		lines('a: |', '  text', '  # part of the value'),
	],
	[
		'строка с решёткой в значении соседа в кавычках остаётся',
		'b',
		lines('a: "text', '  # part of the value"', 'b: 2'),
		lines('a: "text', '  # part of the value"'),
	],
	[
		'значение на следующей строке уходит вместе с ключом',
		'a',
		lines('a:', '  1', 'b: 2'),
		'b: 2\n',
	],
	[
		'многострочный flow-словарь опустел и ушёл целиком',
		'dev.a',
		lines('dev: {', '  a: 1', '}', 'next: 1'),
		lines('next: 1'),
	],
])('yaml-delete: %s', (_, path, current, expected) => {
	expect(render(current, del(path))).toBe(expected);
});

test.each<[string, string, string, string]>([
	['первой', 'a', lines('dev: {', '  a: 1,', '  # about b', '  b: 2', '}'), '# about b'],
	['последней', 'b', lines('dev: {', '  a: 1, # about a', '  b: 2', '}'), '# about a'],
])(
	'yaml-delete: комментарий оставшейся записи flow-словаря цел после удаления %s',
	(_, name, current, comment) => {
		const out = render(current, del(`dev.${name}`));
		expect(out).toContain(comment);
		expect(out).not.toContain(`${name}:`);
	},
);

// Префикс — удаляемый путь, а не путь записи.
test('yaml-delete: запись глубже удаляемого пути не выполняется', () => {
	const set: Change = { file: W, kind: 'yaml-set', path: ['a', 'x'], value: '2' };
	expect(render(lines('b: 1'), [set, drop('a')])).toBe(lines('b: 1'));
});

test.each<[string, string, string, string]>([
	[
		'оставшийся комментарий опустевших словарей не попадает в блочное значение соседа',
		'c.a.v',
		lines('x: |-', '  text', 'c:', '  a:', '    # header', '', '    v: 1'),
		lines('x: |-', '  text', '# header'),
	],
	[
		'комментарий с большим отступом над верхним ключом не задаёт отступ оставшимся',
		'c.a.v',
		lines('k: 1', '  # about c', 'c:', '  a:', '    # header', '', '    v: 1'),
		lines('k: 1', '# header'),
	],
	[
		'пустая строка в конце блочного значения соседа остаётся',
		'b',
		lines('a: |+', '  t', '', 'b: 1'),
		lines('a: |+', '  t', ''),
	],
])('yaml-delete: %s', (_, path, current, expected) => {
	expect(render(current, del(path))).toBe(expected);
});

test.each<[string, string[]]>([
	['из flow-словаря раньше', ['other.x', 'catalog.a']],
	['из блочного раньше', ['catalog.a', 'other.x']],
])('yaml-delete: комментарий в строке ключа цел при удалении %s в одном прогоне', (_, paths) => {
	const current = lines('catalog: # shared', '  a: 1', '  b: 2', 'other: { x: 1, y: 2 }');
	const out = render(current, del(...paths));
	expect(out).toContain('# shared');
	expect(out).toContain('{ y: 2 }');
	expect(out).not.toContain('a: 1');
});

test('yaml-delete: пустая строка в конце файла, не соседняя с удалённой записью, остаётся', () => {
	expect(render(lines('a: 1', 'b: 2', ''), del('a'))).toBe(lines('b: 2', ''));
});
