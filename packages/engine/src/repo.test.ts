import { readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { check, plan, syncRepo } from './check.ts';
import { type PeerEntry, peersBaselineFile } from './peers.ts';
import {
	DEPENDABOT_CONFIGS,
	loadRepo,
	LOCKFILE,
	MOON_TOOLCHAIN_V1,
	MOON_TOOLCHAINS,
	MOON_WORKSPACES,
	type Read,
	readSnapshot,
	RENOVATE_CONFIGS,
	repoFromSnapshot,
	type Snapshot,
	WORKSPACE_FILE,
} from './repo.ts';
import { catalogRefsFiles, ioError, repoDir, testCanon, testRepo } from './testkit.ts';
import { TEST_SETTINGS } from './testkit-sources.ts';

const PEERS_FILE = peersBaselineFile(TEST_SETTINGS.command);

// A snapshot in which every file was read.
const texts = (files: Map<string, string>) =>
	new Map<string, Read>([...files].map(([path, text]) => [path, { text }]));
const fromTexts = (files: Map<string, string>) => repoFromSnapshot(texts(files), PEERS_FILE);

const byTarget = (r: { unreadable: { target: string }[] }) => r.unreadable.map((f) => f.target);

test('a broken root package.json is one unreadable-file, with pnpm-workspace.yaml and without', () => {
	for (const files of [
		new Map([['package.json', '{']]),
		new Map([
			['package.json', '{'],
			['pnpm-workspace.yaml', 'packages: []'],
		]),
	]) {
		const repo = fromTexts(files);
		expect(byTarget(repo)).toEqual(['package.json']);
		expect(repo.unreadable[0]?.code).toBe('unreadable-file');
		expect(repo.packages.size).toBe(0);
	}
});

test('a broken package.json: the reason is the message of the SyntaxError, without the class name', () => {
	const repo = fromTexts(new Map([['package.json', '{']]));
	expect(repo.unreadable[0]?.message).toBe(
		`package.json does not parse: JSON Parse error: Expected '}'`,
	);
});

test('a broken nested package.json is one finding per file, the neighbour is parsed', () => {
	const repo = fromTexts(
		new Map([
			['pnpm-workspace.yaml', 'packages: []'],
			['package.json', '{"name":"root"}'],
			['packages/a/package.json', '{"name":"a"}'],
			['packages/b/package.json', '{'],
		]),
	);
	expect(byTarget(repo)).toEqual(['packages/b/package.json']);
	expect([...repo.packages.keys()].sort()).toEqual(['package.json', 'packages/a/package.json']);
	expect(repo.packages.get('packages/a/package.json')).toEqual({ name: 'a' });
});

test('the order of unreadable: root, pnpm-workspace.yaml, nested, Renovate', () => {
	const repo = fromTexts(
		new Map([
			['renovate.json5', '{'],
			['packages/a/package.json', '{'],
			['pnpm-workspace.yaml', 'a: [\n'],
			['package.json', '{'],
		]),
	);
	expect(byTarget(repo)).toEqual([
		'package.json',
		'pnpm-workspace.yaml',
		'packages/a/package.json',
		'renovate.json5',
	]);
});

test('a broken renovate.json5 is one unreadable-file, there is renovate, no config', () => {
	const repo = fromTexts(new Map([['renovate.json5', '{']]));
	expect(repo.unreadable).toEqual([
		{
			code: 'unreadable-file',
			target: 'renovate.json5',
			message: 'renovate.json5 does not parse: JSON5: invalid end of input at 1:2',
		},
	]);
	expect(repo.renovate).toEqual({ path: 'renovate.json5' });
	expect('config' in (repo.renovate ?? {})).toBe(false);
});

test('Renovate: the first existing one in the order of RENOVATE_CONFIGS is taken, JSON5 comments are read', () => {
	const repo = fromTexts(
		new Map([
			['.github/renovate.json5', '{extends: ["b"]}'],
			['renovate.json', '// c\n{"extends": ["a"]}'],
		]),
	);
	expect(repo.renovate).toEqual({ path: 'renovate.json', config: { extends: ['a'] } });
	expect(repo.unreadable).toEqual([]);
});

const failed = (code: string, what: string): Read => ({
	failed: ioError(code, `${what}, open 'x'`),
});
const triple = (r: { unreadable: { code: string; target: string; message: string }[] }) =>
	r.unreadable.map((f) => [f.code, f.target, f.message]);

test('values: an unreadable root package.json is one unreadable-file, it is not in packages, the path exists', () => {
	const repo = testRepo(testCanon(), {
		'package.json': { failed: ioError('EACCES', "permission denied, open 'package.json'") },
	});
	expect(triple(repo)).toEqual([
		[
			'unreadable-file',
			'package.json',
			"package.json does not parse: EACCES: permission denied, open 'package.json'",
		],
	]);
	expect(repo.packages.has('package.json')).toBe(false);
	expect(repo.paths.has('package.json')).toBe(true);
});

test('values: a read failure and a parse failure are sorted by rank in one list', () => {
	const repo = testRepo(testCanon(), {
		'packages/a/package.json': '{',
		'pnpm-workspace.yaml': failed('EACCES', 'permission denied'),
		'renovate.json': failed('EISDIR', 'illegal operation on a directory'),
		'package.json': failed('EACCES', 'permission denied'),
	});
	expect(byTarget(repo)).toEqual([
		'package.json',
		'pnpm-workspace.yaml',
		'packages/a/package.json',
		'renovate.json',
	]);
});

test('values: the first Renovate config cannot be read: it shadows the next one, which is not parsed', () => {
	const repo = testRepo(testCanon(), {
		'renovate.json5': null,
		'renovate.json': failed('EISDIR', 'illegal operation on a directory'),
		'.github/renovate.json5': '{',
	});
	expect(triple(repo)).toEqual([
		[
			'unreadable-file',
			'renovate.json',
			"renovate.json does not parse: EISDIR: illegal operation on a directory, open 'x'",
		],
	]);
	expect(repo.renovate).toEqual({ path: 'renovate.json' });
	expect(repo.files.get('.github/renovate.json5')).toBe('{');
});

test('values: an unreadable pnpm-workspace.yaml gives a finding, no workspace, the nested package.json are loaded', () => {
	const repo = testRepo(testCanon(), {
		'pnpm-workspace.yaml': { failed: ioError('EACCES', 'permission denied') },
		'packages/a/package.json': '{"name":"a"}',
	});
	expect(triple(repo)).toEqual([
		[
			'unreadable-file',
			'pnpm-workspace.yaml',
			'pnpm-workspace.yaml does not parse: EACCES: permission denied',
		],
	]);
	expect(repo.workspace).toBeUndefined();
	expect(repo.packages.get('packages/a/package.json')).toEqual({ name: 'a' });
});

test('values: an unreadable path that nobody parses is only in paths', () => {
	const repo = testRepo(testCanon(), {
		'.editorconfig': failed('EISDIR', 'illegal operation on a directory'),
	});
	expect(repo.paths.has('.editorconfig')).toBe(true);
	expect(repo.files.has('.editorconfig')).toBe(false);
	expect(repo.unreadable).toEqual([]);
});

test('values: missing in the snapshot means no path', () => {
	const repo = testRepo(testCanon(), { '.editorconfig': { missing: true } });
	expect(repo.paths.has('.editorconfig')).toBe(false);
});

test('values: without pnpm-workspace.yaml in the snapshot a nested package.json is not parsed', () => {
	const repo = testRepo(testCanon(), {
		'pnpm-workspace.yaml': null,
		'packages/a/package.json': '{',
		'packages/b/package.json': failed('EACCES', 'permission denied'),
	});
	expect(repo.unreadable).toEqual([]);
	expect([...repo.packages.keys()]).toEqual(['package.json']);
});

// The only source of unreadable-file is repo.unreadable: the rules are silent about an unreadable file, so
// check gives every finding of the loader exactly once, with a workspace and without.
test("check gives the loader's findings exactly once each, with pnpm-workspace.yaml and without", () => {
	const canon = testCanon();
	const targets = (dir: string) => {
		const repo = loadRepo(dir, canon);
		const reported = check(repo, canon, [])
			.filter((f) => f.code === 'unreadable-file')
			.map((f) => f.target);
		expect(reported).toEqual(byTarget(repo));
		return reported;
	};
	expect(
		targets(
			repoDir({
				'pnpm-workspace.yaml': 'packages: []',
				'package.json': '{',
				'packages/a/package.json': '{"x":',
				'renovate.json5': '{',
			}),
		),
	).toEqual(['package.json', 'packages/a/package.json', 'renovate.json5']);
	expect(targets(repoDir({ 'package.json': '{' }))).toEqual(['package.json']);
});

test('infra: an empty snapshot gives empty packages, no findings, no Renovate', () => {
	const repo = fromTexts(new Map());
	expect(repo.packages.size).toBe(0);
	expect(repo.unreadable).toEqual([]);
	expect(repo.renovate).toBeUndefined();
});

test('the root package.json comes first in packages, even if the snapshot has it after a nested one', () => {
	const repo = fromTexts(
		new Map([
			['packages/a/package.json', '{"name":"a"}'],
			['package.json', '{"name":"root"}'],
			['pnpm-workspace.yaml', 'packages: []'],
		]),
	);
	expect([...repo.packages.keys()]).toEqual(['package.json', 'packages/a/package.json']);
});

test('a package.json that is not an object (null, array) is parsed as empty, not a finding', () => {
	const repo = fromTexts(
		new Map([
			['pnpm-workspace.yaml', 'packages: []'],
			['package.json', 'null'],
			['a/package.json', '[1]'],
		]),
	);
	expect(repo.unreadable).toEqual([]);
	expect(repo.packages.get('package.json')).toEqual({});
	expect(repo.packages.get('a/package.json')).toEqual({});
});

test('Renovate: no file (missing) for the first: the next is taken, no finding', () => {
	const repo = testRepo(testCanon(), {
		'renovate.json5': null,
		'renovate.json': { missing: true },
		'.renovaterc.json': '{ "extends": ["a"] }',
	});
	expect(repo.renovate).toEqual({ path: '.renovaterc.json', config: { extends: ['a'] } });
	expect(repo.unreadable).toEqual([]);
});

test('an unreadable (EACCES) package.json is one unreadable-file, as with the rules', () => {
	const repo = testRepo(testCanon(), {
		'package.json': { failed: ioError('EACCES', "permission denied, open 'package.json'") },
	});
	expect(repo.unreadable).toHaveLength(1);
	expect(repo.unreadable[0]?.message).toStartWith('package.json does not parse: EACCES');
	expect(repo.packages.size).toBe(0);
});

test('an unreadable nested package.json and the root one give a finding each, the order is root, nested', () => {
	const repo = testRepo(testCanon(), {
		'packages/a/package.json': failed('EACCES', 'permission denied'),
		'package.json': failed('EACCES', 'permission denied'),
	});
	expect(byTarget(repo)).toEqual(['package.json', 'packages/a/package.json']);
});

test('an unreadable (EACCES) pnpm-workspace.yaml is one finding', () => {
	const repo = testRepo(testCanon(), {
		'pnpm-workspace.yaml': failed('EACCES', 'permission denied'),
	});
	expect(byTarget(repo)).toEqual(['pnpm-workspace.yaml']);
	expect(repo.unreadable[0]?.message).toStartWith('pnpm-workspace.yaml does not parse: EACCES');
});

// An unreadable nested package.json (read after Renovate is parsed) still comes before the Renovate config.
test('an unreadable nested package.json comes before a Renovate config that did not parse', () => {
	const repo = testRepo(testCanon(), {
		'packages/a/package.json': failed('EACCES', 'permission denied'),
		'renovate.json5': '{',
	});
	expect(byTarget(repo)).toEqual(['packages/a/package.json', 'renovate.json5']);
});

test('a directory (failed) in place of renovate.json shadows renovate.json5, which stays in paths and files', () => {
	const repo = testRepo(testCanon(), {
		'renovate.json': failed('EISDIR', 'illegal operation on a directory'),
		'renovate.json5': '{',
	});
	expect(repo.renovate).toEqual({ path: 'renovate.json' });
	expect(triple(repo)).toEqual([
		[
			'unreadable-file',
			'renovate.json',
			"renovate.json does not parse: EISDIR: illegal operation on a directory, open 'x'",
		],
	]);
	expect(repo.paths.has('renovate.json5')).toBe(true);
	expect(repo.files.get('renovate.json5')).toBe('{');
});

test('a broken pnpm-workspace.yaml: the finding holds only the first line of the yaml error', () => {
	const repo = fromTexts(new Map([['pnpm-workspace.yaml', 'a: [\n']]));
	expect(repo.unreadable).toHaveLength(1);
	const message = repo.unreadable[0]?.message ?? '';
	expect(message).toBe(
		'pnpm-workspace.yaml does not parse: Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1:',
	);
	expect(message).not.toContain('\n');
});

test('broken moon toolchains: the finding holds the first line of the yaml error', () => {
	const repo = fromTexts(new Map([[MOON_TOOLCHAINS, 'a: [\n']]));
	expect(repo.unreadable.map((f) => f.message)).toEqual([
		`${MOON_TOOLCHAINS} does not parse: Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1:`,
	]);
});

test('a broken moon workspace: the finding holds the first line of the yaml error', () => {
	const repo = fromTexts(new Map([['.moon/workspace.yml', 'a: [\n']]));
	expect(repo.unreadable.map((f) => f.message)).toEqual([
		'.moon/workspace.yml does not parse: Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1:',
	]);
});

test('paths: the keys of files and the existing unreadable paths; missing gives no path', () => {
	expect(
		repoFromSnapshot(
			new Map<string, Read>([
				['a.txt', { text: 'x' }],
				['dir', { failed: ioError('EISDIR', "illegal operation on a directory, read 'dir'") }],
				['gone', { missing: true }],
			]),
			PEERS_FILE,
		).paths,
	).toEqual(new Set(['a.txt', 'dir']));
});

test('pnpm-workspace.yaml is parsed into repo.workspace; without the file and on YAML errors there is no document', () => {
	const ok = fromTexts(
		new Map([['pnpm-workspace.yaml', 'catalogs:\n  dev:\n    oxlint: 1.0.0\n']]),
	);
	expect(ok.workspace?.getIn(['catalogs', 'dev', 'oxlint'])).toBe('1.0.0');
	expect(ok.unreadable).toEqual([]);
	expect(fromTexts(new Map()).workspace).toBeUndefined();
	const broken = fromTexts(new Map([['pnpm-workspace.yaml', 'catalogs: [\n  dev: {\n']]));
	expect(broken.workspace).toBeUndefined();
	expect(broken.unreadable).toHaveLength(1);
	expect(broken.unreadable[0]).toMatchObject({
		code: 'unreadable-file',
		target: 'pnpm-workspace.yaml',
	});
	expect(broken.unreadable[0]?.message).toStartWith('pnpm-workspace.yaml does not parse: ');
});

test('repoFromSnapshot does not parse nested package.json without pnpm-workspace.yaml among the paths', () => {
	const files = new Map([
		['package.json', '{}'],
		['packages/a/package.json', '{'],
		['packages/b/package.json', '{}'],
	]);
	const bare = fromTexts(files);
	expect([...bare.packages.keys()]).toEqual(['package.json']);
	expect(bare.unreadable).toEqual([]);
	// the path exists but was not read (a directory): the nested ones are still in scope
	const unreadableWorkspace = repoFromSnapshot(
		new Map<string, Read>([
			...texts(files),
			['pnpm-workspace.yaml', { failed: ioError('EISDIR', 'illegal operation on a directory') }],
		]),
		PEERS_FILE,
	);
	expect(byTarget(unreadableWorkspace)).toEqual(['pnpm-workspace.yaml', 'packages/a/package.json']);
});

test('pnpm-workspace.yaml is unreadable: one finding, no document, the nested are read, check adds no catalog findings', () => {
	const canon = testCanon({ catalogs: { dev: { oxlint: '1.83.0' } } });
	const repo = testRepo(canon, {
		'pnpm-workspace.yaml': failed('EISDIR', 'illegal operation on a directory'),
		'packages/a/package.json': '{',
	});
	expect(byTarget(repo)).toEqual(['pnpm-workspace.yaml', 'packages/a/package.json']);
	expect(repo.unreadable[0]?.message).toStartWith('pnpm-workspace.yaml does not parse: EISDIR');
	expect(repo.workspace).toBeUndefined();
	expect(repo.paths.has('pnpm-workspace.yaml')).toBe(true);
	expect(
		check(repo, canon, []).filter(
			(f) => f.target.startsWith('pnpm-workspace') || f.code.startsWith('catalog'),
		),
	).toMatchObject([{ code: 'unreadable-file', target: 'pnpm-workspace.yaml' }]);
});

test('pnpm-workspace.yaml with YAML errors is one finding instead of a heap of catalog-missing, sync does not fail', () => {
	const canon = testCanon({ catalogs: { dev: { oxlint: '1.83.0', typescript: '7.0.2' } } });
	const broken = 'catalogs: [\n  dev: {\n';
	expect(check(testRepo(canon, { 'pnpm-workspace.yaml': broken }), canon, [])).toMatchObject([
		{ code: 'unreadable-file', target: 'pnpm-workspace.yaml' },
	]);
	const dir = repoDir({
		'pnpm-workspace.yaml': broken,
		'package.json': '{}',
		...catalogRefsFiles(canon),
	});
	expect(syncRepo(dir, canon, []).applied.filter((d) => d.code.startsWith('catalog'))).toEqual([]);
	expect(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')).toBe(broken);
});

// Parity with existsSync: a directory in place of satisfiedBy means the file "exists", the second config is not seeded.
test("a renovate.json directory with the canon's renovate.json5 (satisfiedBy): a plan without file-missing", () => {
	const canon = testCanon({
		files: [
			{
				dest: 'renovate.json5',
				content: '{}',
				strategy: 'create-if-absent',
				satisfiedBy: ['renovate.json', '.renovaterc'],
			},
		],
	});
	const repo = testRepo(canon, {
		'renovate.json5': null,
		'renovate.json': failed('EISDIR', 'illegal operation on a directory'),
	});
	expect(plan(repo, canon)).toEqual([]);
});

test('a directory in place of a create-if-absent file is not an absence, nothing is seeded', () => {
	const canon = testCanon({
		files: [{ dest: 'seed.txt', content: 'a', strategy: 'create-if-absent' }],
	});
	const repo = testRepo(canon, {
		'seed.txt': failed('EISDIR', 'illegal operation on a directory'),
	});
	expect(repo.files.has('seed.txt')).toBe(false);
	expect(repo.paths.has('seed.txt')).toBe(true);
	expect(plan(repo, canon)).toEqual([]);
});

test('a directory in place of a verbatim file stays file-missing, as loudly as before', () => {
	const canon = testCanon({ files: [{ dest: 'seed.txt', content: 'a' }] });
	const repo = testRepo(canon, {
		'seed.txt': failed('EISDIR', 'illegal operation on a directory'),
	});
	expect(plan(repo, canon)).toMatchObject([{ code: 'file-missing', target: 'seed.txt' }]);
});

test('dependabot: a directory in place of the config is an existing path, dependabot-config as on main', () => {
	const repo = testRepo(testCanon(), {
		'.github/dependabot.yml': failed('EISDIR', 'illegal operation on a directory'),
	});
	expect(check(repo, testCanon(), []).filter((f) => f.code === 'dependabot-config')).toMatchObject([
		{ target: '.github/dependabot.yml' },
	]);
});

test('inline-version with an unreadable pnpm-workspace.yaml: the workspace gate goes by the existence of the path', () => {
	const canon = testCanon({ catalogs: { dev: { oxlint: '1.83.0' } } });
	const repo = testRepo(canon, {
		'pnpm-workspace.yaml': failed('EISDIR', 'illegal operation on a directory'),
		'package.json': '{"devDependencies":{"oxlint":"1.0.0"}}',
	});
	expect(check(repo, canon, []).map((f) => f.code)).toContain('inline-version');
});

const PEER_ENTRIES: PeerEntry[] = [
	{ importer: '.', peer: 'zod', kind: 'unmet', by: 'abitype', found: '4' },
	{ importer: 'packages/a', peer: 'react', kind: 'missing', by: 'ui-kit' },
];
const baselineText = (peers: unknown[]): string => JSON.stringify({ version: 1, peers });

test('baseline peers: a parsed one goes to peersBaseline, pnpm-lock.yaml to paths', () => {
	const repo = fromTexts(
		new Map([
			[PEERS_FILE, baselineText(PEER_ENTRIES)],
			[LOCKFILE, 'lockfileVersion: x\n'],
		]),
	);
	expect(repo.peersBaseline).toStrictEqual(PEER_ENTRIES);
	expect(repo.paths.has(LOCKFILE)).toBe(true);
	expect(repo.unreadable).toStrictEqual([]);
	// No file means no field either: a missing file does not become an empty baseline.
	const none = fromTexts(new Map([['package.json', '{}']]));
	expect('peersBaseline' in none).toBe(false);
	expect(none.paths.has(LOCKFILE)).toBe(false);
});

test('baseline peers: a broken one is exactly one unreadable-file with the parse reason, there is no peersBaseline field', () => {
	const conflictWithFound = { importer: '.', peer: 'viem', kind: 'conflict', found: '2' };
	for (const [text, reason] of [
		['{', `not JSON: JSON Parse error: Expected '}'`],
		['{"version":2,"peers":[]}', 'version must be 1'],
		[baselineText([conflictWithFound]), 'peers[0] is not a valid entry'],
		[baselineText([PEER_ENTRIES[0], PEER_ENTRIES[0]]), 'peers[1] repeats an earlier entry'],
	] as const) {
		const repo = fromTexts(new Map([[PEERS_FILE, text]]));
		expect(triple(repo), text).toStrictEqual([
			['unreadable-file', PEERS_FILE, `${PEERS_FILE} does not parse: ${reason}`],
		]);
		expect(
			repo.unreadable[0]?.message.startsWith('.stack-peers-baseline.json does not parse: '),
		).toBe(true);
		expect('peersBaseline' in repo, text).toBe(false);
	}
});

test('baseline peers: a read failure is unreadable-file', () => {
	const repo = repoFromSnapshot(
		new Map([[PEERS_FILE, { failed: new Error('EACCES') }]]),
		PEERS_FILE,
	);
	expect(triple(repo)).toStrictEqual([
		[
			'unreadable-file',
			'.stack-peers-baseline.json',
			'.stack-peers-baseline.json does not parse: EACCES',
		],
	]);
	expect('peersBaseline' in repo).toBe(false);
	expect(repo.paths.has(PEERS_FILE)).toBe(true);
});

// The disk adapter: we check the values of the snapshot, not the findings.
const read = (snapshot: Snapshot, path: string): Read => snapshot.get(path) as Read;
const nested = (snapshot: Snapshot) =>
	[...snapshot.keys()].filter((p) => p.endsWith('package.json')).sort();

test('readSnapshot: no file, ENOTDIR and ELOOP are missing; a directory is failed with EISDIR', () => {
	const dir = repoDir({
		'.github': 'not a directory',
		'renovate.json5/inner.txt': 'x',
		'package.json': '{}',
	});
	symlinkSync('renovate.json', join(dir, 'renovate.json'));
	const snapshot = readSnapshot(dir, testCanon());
	expect(read(snapshot, 'package.json')).toEqual({ text: '{}' });
	expect(read(snapshot, '.renovaterc.json')).toEqual({ missing: true });
	expect(read(snapshot, '.github/renovate.json')).toEqual({ missing: true });
	expect(read(snapshot, 'renovate.json')).toEqual({ missing: true });
	expect(read(snapshot, WORKSPACE_FILE)).toEqual({ missing: true });
	const dirRead = read(snapshot, 'renovate.json5');
	expect(dirRead).toHaveProperty('failed');
	expect((dirRead as { failed: Error }).failed).toMatchObject({ code: 'EISDIR' });
});

test('readSnapshot: nested package.json are read only with pnpm-workspace.yaml (text or failed) and outside SKIP', () => {
	const tree = {
		'package.json': '{}',
		'packages/a/package.json': '{}',
		'node_modules/x/package.json': '{',
		'.worktrees/w/package.json': '{',
		'.moon/cache/c/package.json': '{',
		'packages/a/dist/package.json': '{',
		'build/package.json': '{',
	};
	const expected = ['package.json', 'packages/a/package.json'];
	const withText = readSnapshot(
		repoDir({ ...tree, 'pnpm-workspace.yaml': 'packages: []' }),
		testCanon(),
	);
	expect(nested(withText)).toEqual(expected);
	expect(read(withText, 'packages/a/package.json')).toEqual({ text: '{}' });
	const withDir = readSnapshot(
		repoDir({ ...tree, 'pnpm-workspace.yaml/inner.txt': 'x' }),
		testCanon(),
	);
	expect(nested(withDir)).toEqual(expected);
	expect(nested(readSnapshot(repoDir(tree), testCanon()))).toEqual(['package.json']);
});

test("readSnapshot: the candidates are package.json, pnpm-workspace.yaml, the canon's dest and satisfiedBy, Renovate, dependabot, .moon/toolchains.yml, .moon/toolchain.yml, .moon/workspace.yml, baseline peers and pnpm-lock.yaml", () => {
	const dir = repoDir({
		'.github/renovate.json5': '{}',
		'.github/dependabot.yml': 'version: 2',
		'.github/dependabot.yaml': 'version: 3',
		'seed.txt': 'a',
		'alt/seed.txt': 'b',
		'other.txt': 'x',
		'pnpm-lock.yaml': 'lockfileVersion: x\n',
	});
	const snapshot = readSnapshot(
		dir,
		testCanon({
			files: [
				{
					dest: 'renovate.json5',
					content: '{}',
					strategy: 'create-if-absent',
					satisfiedBy: ['.github/renovate.json5'],
				},
				{
					dest: 'seed.txt',
					content: 'a',
					strategy: 'create-if-absent',
					satisfiedBy: ['alt/seed.txt'],
				},
			],
		}),
	);
	expect([...snapshot.keys()].sort()).toEqual(
		[
			'package.json',
			WORKSPACE_FILE,
			'renovate.json5',
			'.github/renovate.json5',
			'seed.txt',
			'alt/seed.txt',
			...RENOVATE_CONFIGS,
			...DEPENDABOT_CONFIGS,
			MOON_TOOLCHAINS,
			MOON_TOOLCHAIN_V1,
			...MOON_WORKSPACES,
			PEERS_FILE,
			LOCKFILE,
		]
			.filter((p, i, all) => all.indexOf(p) === i)
			.sort(),
	);
	expect(read(snapshot, 'pnpm-lock.yaml')).toEqual({ text: 'lockfileVersion: x\n' });
	expect(read(snapshot, '.stack-peers-baseline.json')).toEqual({ missing: true });
	expect(read(snapshot, 'seed.txt')).toEqual({ text: 'a' });
	expect(read(snapshot, 'alt/seed.txt')).toEqual({ text: 'b' });
	expect(read(snapshot, '.github/dependabot.yml')).toEqual({ text: 'version: 2' });
	expect(read(snapshot, '.github/dependabot.yaml')).toEqual({ text: 'version: 3' });
	expect(read(snapshot, 'renovate.json5')).toEqual({ missing: true });
	expect(snapshot.has('other.txt')).toBe(false);
});
