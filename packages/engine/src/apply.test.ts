import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { isSeq, parseDocument } from 'yaml';

import { applyChanges, renderChanges } from './apply.ts';
import type { Change } from './findings.ts';
import { repoDir } from './testkit.ts';

test('two entries of one catalog give one result per file, with both entries and the comment intact', () => {
	const ws =
		'packages:\n  - packages/*\ncatalogs:\n  # from the canon\n  dev:\n    oxlint: 1.70.0\n';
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
	expect(text).toContain('# from the canon');
	expect(text).toContain('oxlint: 1.83.0');
	expect(text).toContain('typescript: 7.0.2');
});

test('different kinds of edits to one file are a program error', () => {
	expect(() =>
		renderChanges(new Map(), [
			{ file: 'a', kind: 'write', content: 'x' },
			{ file: 'a', kind: 'json-set', path: ['k'], value: 'v' },
		]),
	).toThrow('conflicting changes for a');
});

test('of two write entries to one file the last wins', () => {
	const out = renderChanges(new Map(), [
		{ file: 'a', kind: 'write', content: 'first' },
		{ file: 'a', kind: 'write', content: 'second' },
	]);
	expect(out.get('a')).toBe('second');
});

test('consecutive json-set on one file: both edits are in it, indentation is intact', () => {
	const out = renderChanges(new Map([['p.json', '{\n    "a": "1",\n    "b": "2"\n}\n']]), [
		{ file: 'p.json', kind: 'json-set', path: ['a'], value: 'x' },
		{ file: 'p.json', kind: 'json-set', path: ['b'], value: 'y' },
	]);
	expect(out.get('p.json')).toBe('{\n    "a": "x",\n    "b": "y"\n}\n');
});

const WS = 'packages:\n  - packages/*\n# from the canon\ncatalogs:\n  dev:\n    a: 1.0.0\n';

test('applyChanges: write to a nested path creates the directories, yaml-set edits a file from the snapshot', () => {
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
		'packages:\n  - packages/*\n# from the canon\ncatalogs:\n  dev:\n    a: 2.0.0\n    b: 3.0.0\n',
	);
});

// The loader reads the disk, once: the applier edits what is in the snapshot, not what is on disk now.
test('applyChanges: the current content is taken from the snapshot, not from disk', () => {
	const root = repoDir({ 'ws.yaml': 'disk: 1\n' });
	applyChanges(
		root,
		[{ file: 'ws.yaml', kind: 'yaml-set', path: ['snap'], value: '2' }],
		new Map([['ws.yaml', 'snapshot: 1\n']]),
	);
	expect(readFileSync(join(root, 'ws.yaml'), 'utf8')).toBe("snapshot: 1\nsnap: '2'\n");
});

test('applyChanges: a file absent from the snapshot is created by the edit', () => {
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
	['the key is absent', 'packages:\n  - packages/*\n'],
	['the key has no value', 'packages:\n  - packages/*\nlist:\n'],
	['an empty sequence', 'packages:\n  - packages/*\nlist: []\n'],
	['the file is empty', ''],
	['there is no file', undefined],
])(
	'yaml-append: %s, the sequence is created and entries follow the order of the edits',
	(_, current) => {
		const out = render(current, [append('a@1'), append('@scope/b@2')]);
		expect(isSeq(parseDocument(out).get('list'))).toBe(true);
		expect(js(out)).toEqual({ ...js(current ?? ''), list: ['a@1', '@scope/b@2'] });
	},
);

test('yaml-append: an existing sequence is appended to; other entries, order and comments are intact', () => {
	const current =
		'# header\nlist:\n  # about foo\n  - foo@1.0.0 # kept\n  - bar\n  # tail\nnext: 1\n';
	const out = render(current, [append('a@1'), append('@scope/b@2')]);
	expect(js(out)).toEqual({ list: ['foo@1.0.0', 'bar', 'a@1', '@scope/b@2'], next: 1 });
	for (const comment of ['# header', '# about foo', '# kept', '# tail']) {
		expect(out).toContain(comment);
	}
	// Like catalog keys: a scoped name is single-quoted, otherwise oxfmt goes red at the consumer.
	expect(out).toContain("  - '@scope/b@2'\n");
});

test.each([
	['on the key line', 'list: # kept\nnext: 1\n', '# kept'],
	['under the key', 'list:\n  # later\nnext: 1\n', '# later'],
])('yaml-append: a key without a value keeps the comment %s', (_, current, comment) => {
	const out = render(current, [append('a@1')]);
	expect(js(out)).toEqual({ list: ['a@1'], next: 1 });
	expect(out).toContain(comment);
});

const setIn = (...path: string[]): Change => ({ file: W, kind: 'yaml-set', path, value: '2.0.0' });

test.each([
	['a top-level key', 'a:\nnext: 1\n', 'a:\n  b:\n    c: 2.0.0\nnext: 1\n'],
	['a nested key', 'a:\n  b:\n  d: 1\n', 'a:\n  b:\n    c: 2.0.0\n  d: 1\n'],
	['a comment on the key line', 'a:\n  b: # why\n', 'a:\n  b:\n    # why\n    c: 2.0.0\n'],
	[
		'a comment under the key',
		'a:\n  # why\nnext: 1\n',
		'a:\n  # why\n  b:\n    c: 2.0.0\nnext: 1\n',
	],
	['an anchor', 'a:\n  b: &x\nown: *x\n', 'a:\n  b: &x\n    c: 2.0.0\nown: *x\n'],
	[
		'an explicit null under a comment',
		'a:\n  b:\n    # why\n    ~\n',
		'a:\n  b:\n    # why\n    c: 2.0.0\n',
	],
	[
		'both comments: on the key line and above an explicit null',
		'a:\n  b: # one\n    # two\n    ~\n',
		'a:\n  b:\n    # one\n    # two\n    c: 2.0.0\n',
	],
	[
		'a comment above null and one on its line, in this order',
		'a:\n  b:\n    # why\n    ~ # t\n',
		'a:\n  b:\n    # why\n    # t\n    c: 2.0.0\n',
	],
])(
	'yaml-set: a key without a value on the write path becomes a map (%s)',
	(_, current, expected) => {
		expect(render(current, [setIn('a', 'b', 'c')])).toBe(expected);
	},
);

test('yaml-append: a key without a value on the write path becomes a map', () => {
	expect(render('a:\n', [append('x', ['a', 'list'])])).toBe('a:\n  list:\n    - x\n');
});

test('yaml-set: a value on the write path is not overwritten, it is an error', () => {
	expect(() => render('a: 5\n', [setIn('a', 'b')])).toThrow('Expected YAML collection at a');
});

test('yaml-append: non-string elements of the sequence stay in place', () => {
	const out = render('list:\n  - 5\n  - { a: b }\n  -\n', [append('a@1')]);
	expect(js(out).list).toEqual([5, { a: 'b' }, null, 'a@1']);
});

test('yaml-set and yaml-append on one file are compatible, their relative order does not affect the result', () => {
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
	['a scalar', 'list: foo\n'],
	['map', 'list: { a: b }\n'],
	['alias', 'shared: &shared\n  - a\nlist: *shared\n'],
])('yaml-append: %s at the path is an error naming the file and the key', (_, current) => {
	expect(() => render(current, [append('a@1')])).toThrow(
		'pnpm-workspace.yaml: list is not a sequence',
	);
});

test('yaml-append: a nested path creates the missing nodes, the error gives the path with dots', () => {
	expect(js(render('b: 1\n', [append('x', ['a', 'list'])]))).toEqual({ b: 1, a: { list: ['x'] } });
	expect(() => render('a:\n  list: 5\n', [append('x', ['a', 'list'])])).toThrow(
		'pnpm-workspace.yaml: a.list is not a sequence',
	);
});

test.each<[string, Change]>([
	['write', { file: W, kind: 'write', content: 'x' }],
	['json-set', { file: W, kind: 'json-set', path: ['k'], value: 'v' }],
])('yaml-append and %s on one file are a program error', (_, other) => {
	expect(() => render('', [append('a@1'), other])).toThrow(`conflicting changes for ${W}`);
	expect(() => render('', [other, append('a@1')])).toThrow(`conflicting changes for ${W}`);
});

test('two splice edits of one file are both in the result, offsets do not shift', () => {
	const out = renderChanges(new Map([['w.yml', 'a: 1\nb: 2\n']]), [
		{ file: 'w.yml', kind: 'splice', edits: [{ start: 3, end: 4, text: '100' }] },
		{ file: 'w.yml', kind: 'splice', edits: [{ start: 8, end: 9, text: '200' }] },
	]);
	expect(out.get('w.yml')).toBe('a: 100\nb: 200\n');
});

test('splice together with write on one file is a conflict', () => {
	expect(() =>
		renderChanges(new Map([['w.yml', 'a: 1\n']]), [
			{ file: 'w.yml', kind: 'splice', edits: [{ start: 3, end: 4, text: '2' }] },
			{ file: 'w.yml', kind: 'write', content: 'x' },
		]),
	).toThrow('conflicting changes for w.yml');
});

test('two overlapping splices of one file are a conflict', () => {
	expect(() =>
		renderChanges(new Map([['w.yml', 'abc']]), [
			{ file: 'w.yml', kind: 'splice', edits: [{ start: 0, end: 2, text: 'x' }] },
			{ file: 'w.yml', kind: 'splice', edits: [{ start: 1, end: 3, text: 'y' }] },
		]),
	).toThrow('conflicting changes for w.yml');
});

test('splice of a file absent from the snapshot is an error', () => {
	expect(() =>
		renderChanges(new Map(), [
			{ file: 'w.yml', kind: 'splice', edits: [{ start: 0, end: 0, text: 'x' }] },
		]),
	).toThrow('w.yml: splice needs the file');
});

// A document with `---` emptied by deletions is not empty: its content is a null scalar.
test.each([
	[
		'no comment',
		'---\ncatalog:\n  react: 19.0.0\n',
		'---\ncatalogs:\n  libs:\n    react: 19.3.1\n',
	],
	[
		'a comment under `---` stays',
		'---\n# header\n\ncatalog:\n  react: 19.0.0\n',
		'---\n# header\ncatalogs:\n  libs:\n    react: 19.3.1\n',
	],
	[
		'a comment on the `---` line stays',
		'--- # header\ncatalog:\n  react: 19.0.0\n',
		'---\n# header\ncatalogs:\n  libs:\n    react: 19.3.1\n',
	],
])('a write into a `---` document emptied by deletions: %s', (_, current, expected) => {
	const changes: Change[] = [
		{ file: W, kind: 'yaml-delete', path: ['catalog', 'react'] },
		{ file: W, kind: 'yaml-set', path: ['catalogs', 'libs', 'react'], value: '19.3.1' },
	];
	expect(render(current, changes)).toBe(expected);
});

test('a write into an explicit null document keeps the comment above it', () => {
	const change: Change = { file: W, kind: 'yaml-set', path: ['a'], value: 'x' };
	expect(render('# header\n~\n', [change])).toBe('# header\na: x\n');
});

test('a write into a single-value document is an error, the value is not overwritten', () => {
	expect(() => render('5\n', [setIn('a')])).toThrow(
		'Expected a YAML collection as document contents',
	);
});
