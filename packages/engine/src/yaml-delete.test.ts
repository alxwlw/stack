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

test('yaml-delete: the first entry leaves with its comment, the second keeps its own', () => {
	expect(render(CATALOGS, [drop('catalogs', 'build', 'vite')])).toBe(
		lines('catalogs:', '  # bundler', '  build:', '    # second', '    yaml: 2.9.1', ...TAIL),
	);
});

test('yaml-delete: the second entry leaves with its comment', () => {
	expect(render(CATALOGS, [drop('catalogs', 'build', 'yaml')])).toBe(
		lines('catalogs:', '  # bundler', '  build:', '    # first', '    vite: 8.3.8', ...TAIL),
	);
});

test('yaml-delete: an emptied catalog leaves with its key and the comment above it', () => {
	const changes = [drop('catalogs', 'build', 'vite'), drop('catalogs', 'build', 'yaml')];
	expect(render(CATALOGS, changes)).toBe(lines('catalogs:', ...TAIL));
});

test('yaml-delete: the top key is emptied too', () => {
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
	['removal before write', [drop('catalogs', 'ui', 'clsx'), setReact]],
	['write before removal', [setReact, drop('catalogs', 'ui', 'clsx')]],
])(
	'yaml-delete: a write to the same catalog does not depend on the order of edits: %s',
	(_, changes) => {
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
	},
);

test('yaml-delete: no such path, the text is unchanged', () => {
	expect(render(CATALOGS, [drop('catalogs', 'none', 'x')])).toBe(CATALOGS);
});

test('yaml-delete together with a json-set of the same file is a conflict', () => {
	const json: Change = { file: W, kind: 'json-set', path: ['k'], value: 'v' };
	expect(() => render(CATALOGS, [drop('catalogs', 'ui', 'clsx'), json])).toThrow(
		'conflicting changes for',
	);
});

// The "leaves with its key" rule is about maps emptied by a removal: a map that was empty from the start is not ours.
test('yaml-delete: an empty map the removal did not touch stays', () => {
	const current = lines('catalogs:', '  empty: {}', '  ui:', '    clsx: 2.1.1');
	const changes = [drop('catalogs', 'empty', 'x'), drop('catalogs', 'ui', 'clsx')];
	expect(render(current, changes)).toBe(lines('catalogs:', '  empty: {}'));
});

test('yaml-delete: the blank line before the second entry does not stay under the key once the first entry is removed', () => {
	const current = lines('catalogs:', '  ui:', '    a: 1', '', '    b: 2');
	expect(render(current, [drop('catalogs', 'ui', 'a')])).toBe(
		lines('catalogs:', '  ui:', '    b: 2'),
	);
});

test('yaml-delete: a removal after all writes does not recreate the catalog, it stays in place', () => {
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
		'a comment on the key line stays',
		['catalog.a'],
		lines('catalog: # shared', '  # own', '  a: 1', '  b: 2'),
		lines('catalog: # shared', '  b: 2'),
	],
	[
		'a comment on a nested key line stays',
		['catalogs.dev.a'],
		lines('catalogs:', '  dev: # tooling', '    a: 1', '    b: 2'),
		lines('catalogs:', '  dev: # tooling', '    b: 2'),
	],
	[
		'a comment on the key line above an emptied first catalog stays',
		['catalogs.dev.a'],
		lines('catalogs: # managed', '  dev:', '    a: 1', '  ui:', '    b: 2'),
		lines('catalogs: # managed', '  ui:', '    b: 2'),
	],
	[
		'a header separated by a blank line above the second entry stays',
		['catalog.b'],
		lines('catalog:', '  a: 1', '  # ---- react ----', '', '  # about b', '  b: 2', '  c: 3'),
		lines('catalog:', '  a: 1', '  # ---- react ----', '', '  c: 3'),
	],
	[
		'a header above an entry without a comment of its own stays',
		['catalog.b'],
		lines('catalog:', '  a: 1', '  # ---- react ----', '', '  b: 2', '  c: 3'),
		lines('catalog:', '  a: 1', '  # ---- react ----', '', '  c: 3'),
	],
	[
		'a header separated by a blank line above the first entry stays',
		['catalog.a'],
		lines('catalog:', '  # section', '', '  a: 1', '  b: 2'),
		lines('catalog:', '  # section', '', '  b: 2'),
	],
	[
		'a header above an emptied catalog stays',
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
		'a header inside an emptied catalog stays at the level of its key',
		['catalogs.build.vite'],
		lines('catalogs:', '  build:', '    # section', '', '    vite: 1', '', '  ui:', '    a: 1'),
		lines('catalogs:', '  # section', '', '  ui:', '    a: 1'),
	],
	[
		'a blank line between groups stays',
		['catalog.b'],
		lines('catalog:', '  a: 1', '', '  b: 2', '  c: 3'),
		lines('catalog:', '  a: 1', '', '  c: 3'),
	],
	[
		'the blank line after a removed entry stays',
		['catalog.b'],
		lines('catalog:', '  a: 1', '  b: 2', '', '  c: 3'),
		lines('catalog:', '  a: 1', '', '  c: 3'),
	],
	[
		'blank lines on both sides merge into one',
		['catalog.b'],
		lines('catalog:', '  a: 1', '', '  b: 2', '', '  c: 3'),
		lines('catalog:', '  a: 1', '', '  c: 3'),
	],
	[
		'the last entry does not pile up blank lines before the next key',
		['catalog.b'],
		lines('catalog:', '  a: 1', '', '  b: 2', '', 'next: 1'),
		lines('catalog:', '  a: 1', '', 'next: 1'),
	],
	[
		'the last entry of the file leaves no blank line at the end',
		['catalog.b'],
		lines('catalog:', '  a: 1', '', '  b: 2'),
		lines('catalog:', '  a: 1'),
	],
	[
		'an emptied catalog that is not the first does not take the blank line after itself',
		['catalogs.build.vite'],
		lines('catalogs:', '  a:', '    x: 1', '  build:', '    vite: 1', '', '  ui:', '    y: 1'),
		lines('catalogs:', '  a:', '    x: 1', '', '  ui:', '    y: 1'),
	],
	[
		'non-canonical text outside the entry is not rewritten',
		['a.x'],
		lines('a:', '    x: 1', '    y:    2   # y', 'list:', '- z'),
		lines('a:', '    y:    2   # y', 'list:', '- z'),
	],
	['the path goes through a value, the text is unchanged', ['a.x'], lines('a: 1'), lines('a: 1')],
	[
		'blank lines around a top-level entry merge into one',
		['b'],
		lines('a: 1', '', 'b: 2', '', 'c: 3'),
		lines('a: 1', '', 'c: 3'),
	],
	['from a flow map', ['dev.a'], lines('dev: { a: 1, b: 2 }'), lines('dev: { b: 2 }')],
	[
		'an emptied flow map leaves with its key',
		['dev.a', 'dev.b'],
		lines('dev: { a: 1, b: 2 }', 'next: 1'),
		lines('next: 1'),
	],
	['all the entries of the file', ['a'], lines('a: 1'), ''],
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

test('yaml-delete: workspace: the first, a middle and the last entry and a whole catalog in one pass', () => {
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

// The text that is canonical for yaml comes from writing the same value again; after a removal from it
// the next such write changes nothing.
test('yaml-delete: after a removal from canonical text, writing the same value does not change it', () => {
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
	['first', 'a', 'dev: { b: 2, c: 3 }'],
	['middle', 'b', 'dev: { a: 1, c: 3 }'],
	['last', 'c', 'dev: { a: 1, b: 2 }'],
])('yaml-delete: flow map, the %s entry leaves', (_, name, expected) => {
	expect(render(lines('dev: { a: 1, b: 2, c: 3 }'), del(`dev.${name}`))).toBe(lines(expected));
});

test('yaml-delete: a write at a removed path is not performed, the other writes of the file are', () => {
	const set: Change = { file: W, kind: 'yaml-set', path: ['a', 'x'], value: '2' };
	const other: Change = { file: W, kind: 'yaml-set', path: ['b'], value: '3' };
	expect(render(lines('a:', '  x: 1', '  y: 1'), [set, other, drop('a', 'x')])).toBe(
		lines('a:', '  y: 1', "b: '3'"),
	);
});

test('yaml-delete: a comment on the key line of an emptied catalog survives a write into it', () => {
	const set: Change = { file: W, kind: 'yaml-set', path: ['catalogs', 'dev', 'b'], value: '2' };
	const current = lines('catalogs:', '  dev: # tooling', '    a: 1');
	expect(render(current, [set, drop('catalogs', 'dev', 'a')])).toBe(
		lines('catalogs:', '  dev:', '    # tooling', "    b: '2'"),
	);
});

test('yaml-delete: an emptied flow map with a write stays and takes it', () => {
	const set: Change = { file: W, kind: 'yaml-set', path: ['dev', 'b'], value: '2' };
	expect(render(lines('dev: { a: 1 }'), [set, drop('dev', 'a')])).toBe(lines("dev: { b: '2' }"));
});

test('yaml-delete: comments on the key line and under it survive a write into an emptied catalog', () => {
	const set: Change = { file: W, kind: 'yaml-set', path: ['dev', 'b'], value: '2' };
	const current = lines('dev: # key', '  # header', '', '  a: 1');
	expect(render(current, [set, drop('dev', 'a')])).toBe(
		lines('dev:', '  # key', '  # header', "  b: '2'"),
	);
});

test.each<[string, string[], string]>([
	['a map', ['catalogs', 'dev'], lines('catalogs:', '  dev:', '    a: 1')],
	['a flow map', ['a'], lines('a: { x: 1 }')],
	['a sequence', ['a'], lines('a:', '  - 1')],
	['a flow sequence', ['a'], lines('a: [1]')],
	['a block scalar', ['a'], lines('a: |', '  text')],
	['a folded scalar', ['a'], lines('a: >', '  text')],
	['a two-line quoted string', ['a'], lines("a: 'one", "  two'")],
	['a two-line unquoted scalar', ['a'], lines('a: one', '  two')],
	['an empty value', ['a'], lines('a:', 'b: 1')],
	['a null value', ['a'], lines('a: ~')],
	['a key without a value in a flow map', ['a', 'y'], lines('a: { x: 1, y }')],
	['an explicit key without a value', ['a'], lines('? a', 'b: 1')],
	['an anchored value', ['a'], lines('a: &v 1', 'b: *v')],
	['an alias', ['b'], lines('a: &v 1', 'b: *v')],
])('yaml-delete: %s is not removed: an error with the file and path', (_, path, current) => {
	expect(() => render(current, [drop(...path)])).toThrow(
		`pnpm-workspace.yaml: ${path.join('.')} is not a one-line scalar without an anchor`,
	);
	expect(deletable(parseDocument(current), current, path)).toBe(false);
});

test.each<[string, string[], string]>([
	['an entry in an anchored map', ['c', 'dev', 'a'], lines('c:', '  dev: &d', '    a: 1', 'x: *d')],
	['an entry in an anchored flow map', ['c', 'a'], lines('c: &d { a: 1, b: 2 }', 'x: *d')],
	[
		'an entry under an anchored map higher up',
		['c', 'dev', 'a'],
		lines('c: &d', '  dev:', '    a: 1', 'x: *d'),
	],
	['an entry with an anchored key', ['c', 'a'], lines('c:', '  &k a: 1', '  b: 2', 'x: *k')],
	['an entry of a map with an anchored key', ['c', 'a'], lines('&k c:', '  a: 1', 'x: *k')],
])('yaml-delete: %s is not removed: an error with the file and path', (_, path, current) => {
	expect(() => render(current, [drop(...path)])).toThrow(
		`pnpm-workspace.yaml: ${path.join('.')} is under a YAML anchor`,
	);
	expect(deletable(parseDocument(current), current, path)).toBe(false);
});

test('deletable: a one-line version is, a missing entry or a map under an alias is not', () => {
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
		'lines with a hash in the block value of a neighbour stay',
		'b',
		lines('a: |', '  text', '  # part of the value', 'b: 2'),
		lines('a: |', '  text', '  # part of the value'),
	],
	[
		'a line with a hash in the quoted value of a neighbour stays',
		'b',
		lines('a: "text', '  # part of the value"', 'b: 2'),
		lines('a: "text', '  # part of the value"'),
	],
	['a value on the next line leaves with its key', 'a', lines('a:', '  1', 'b: 2'), 'b: 2\n'],
	[
		'an emptied multi-line flow map leaves whole',
		'dev.a',
		lines('dev: {', '  a: 1', '}', 'next: 1'),
		lines('next: 1'),
	],
])('yaml-delete: %s', (_, path, current, expected) => {
	expect(render(current, del(path))).toBe(expected);
});

test.each<[string, string, string, string]>([
	['the first', 'a', lines('dev: {', '  a: 1,', '  # about b', '  b: 2', '}'), '# about b'],
	['the last', 'b', lines('dev: {', '  a: 1, # about a', '  b: 2', '}'), '# about a'],
])(
	'yaml-delete: the comment of the remaining flow map entry survives removing %s one',
	(_, name, current, comment) => {
		const out = render(current, del(`dev.${name}`));
		expect(out).toContain(comment);
		expect(out).not.toContain(`${name}:`);
	},
);

// The prefix is the removed path, not the path of the write.
test('yaml-delete: a write deeper than the removed path is not performed', () => {
	const set: Change = { file: W, kind: 'yaml-set', path: ['a', 'x'], value: '2' };
	expect(render(lines('b: 1'), [set, drop('a')])).toBe(lines('b: 1'));
});

test.each<[string, string, string, string]>([
	[
		'the remaining comment of emptied maps does not get into the block value of a neighbour',
		'c.a.v',
		lines('x: |-', '  text', 'c:', '  a:', '    # header', '', '    v: 1'),
		lines('x: |-', '  text', '# header'),
	],
	[
		'a more indented comment above the top key does not set the indent of the remaining ones',
		'c.a.v',
		lines('k: 1', '  # about c', 'c:', '  a:', '    # header', '', '    v: 1'),
		lines('k: 1', '# header'),
	],
	[
		'a blank line at the end of the block value of a neighbour stays',
		'b',
		lines('a: |+', '  t', '', 'b: 1'),
		lines('a: |+', '  t', ''),
	],
])('yaml-delete: %s', (_, path, current, expected) => {
	expect(render(current, del(path))).toBe(expected);
});

test.each<[string, string[]]>([
	['from the flow map first', ['other.x', 'catalog.a']],
	['from the block map first', ['catalog.a', 'other.x']],
])('yaml-delete: the comment on the key line survives removing %s in one pass', (_, paths) => {
	const current = lines('catalog: # shared', '  a: 1', '  b: 2', 'other: { x: 1, y: 2 }');
	const out = render(current, del(...paths));
	expect(out).toContain('# shared');
	expect(out).toContain('{ y: 2 }');
	expect(out).not.toContain('a: 1');
});

test('yaml-delete: a blank line at the end of the file that is not next to the removed entry stays', () => {
	expect(render(lines('a: 1', 'b: 2', ''), del('a'))).toBe(lines('b: 2', ''));
});
