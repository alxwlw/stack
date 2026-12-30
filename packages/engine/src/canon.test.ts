import { expect, test } from 'bun:test';

import { canonFor, type CanonSource, knownGroups, readCanonSource } from './canon.ts';
import { type StackConfig, StackConfigError } from './config.ts';
import { repoDir } from './testkit.ts';
import {
	ACME_PACKAGE_JSON,
	ACME_SETTINGS,
	acmeSource,
	pinFree,
	rulesWithout,
	TEST_PACKAGE_JSON,
	TEST_SETTINGS,
} from './testkit-sources.ts';

const cfg = (over: Partial<StackConfig> = {}): StackConfig => ({
	profile: 'app',
	with: [],
	exceptions: [],
	...over,
});

const PROTOTOOLS = 'node = "26.8.1"\npnpm = "11.15.0"\n\n[plugins]\nx = "file://x.toml"\n';

// A literal source: nothing is read from disk, canonFor gets the canon as a value.
function fixtureSource(): CanonSource {
	return {
		settings: { ...TEST_SETTINGS, groups: [] },
		entries: [
			{
				src: 'files/editorconfig',
				dest: '.editorconfig',
				appliesTo: ['app', 'sol', 'ops'],
				content: 'root = true\n',
			},
			{
				src: 'files/gitleaks-local.toml',
				dest: '.gitleaks.toml',
				appliesTo: ['app', 'sol', 'ops'],
				strategy: 'create-if-absent',
				content: '[extend]\n',
			},
			{
				src: 'files/prototools',
				dest: '.prototools',
				appliesTo: ['app', 'ops'],
				content: PROTOTOOLS,
			},
			{
				src: 'files/sol.prototools',
				dest: '.prototools',
				appliesTo: ['sol'],
				content: 'node = "0.0.0-fixture"\npnpm = "0.0.0-fixture"\n',
			},
			{
				src: 'files/moon-task.yml',
				dest: '.moon/tasks/stack.yml',
				appliesTo: ['app'],
				group: 'moon-tasks',
				content: 'tasks: {}\n',
			},
		],
		catalogs: { dev: { oxlint: '1.83.0', typescript: '7.0.2' }, libs: { react: '19.2.7' } },
		groups: { files: ['moon-tasks'], catalogs: ['libs'] },
		manifest: { name: '@test/stack', version: '0.0.0' },
	};
}

// A source with replaced content of the files/prototools entry.
function withPrototools(content: string): CanonSource {
	const source = fixtureSource();
	return {
		...source,
		entries: source.entries.map((e) => (e.src === 'files/prototools' ? { ...e, content } : e)),
	};
}

test('canonFor: the profile files with content and strategy; another profile and another group do not arrive', () => {
	expect(canonFor(fixtureSource(), cfg()).files).toEqual([
		{ dest: '.editorconfig', content: 'root = true\n' },
		{ dest: '.gitleaks.toml', content: '[extend]\n', strategy: 'create-if-absent' },
		{ dest: '.prototools', content: PROTOTOOLS },
	]);
});

test('canonFor: a group file arrives only when `with` names its group', () => {
	const source = fixtureSource();
	const dests = (c: StackConfig) => canonFor(source, c).files.map((f) => f.dest);
	expect(dests(cfg())).not.toContain('.moon/tasks/stack.yml');
	expect(dests(cfg({ with: ['moon-tasks'] }))).toContain('.moon/tasks/stack.yml');
});

test('canonFor: catalogs: dev always, a group only when `with` names its group', () => {
	const source = fixtureSource();
	const dev = { oxlint: '1.83.0', typescript: '7.0.2' };
	expect(canonFor(source, cfg()).catalogs).toEqual({ dev });
	const withGroups = canonFor(source, cfg({ with: ['libs'] })).catalogs;
	expect(Object.keys(withGroups)).toEqual(['dev', 'libs']);
	expect(withGroups).toEqual({ dev, libs: { react: '19.2.7' } });
});

test('canonFor: an unknown group in with is a StackConfigError with its name and the list of allowed ones', () => {
	const source = fixtureSource();
	expect(() => canonFor(source, cfg({ with: ['moon-task'] }))).toThrow(StackConfigError);
	expect(() => canonFor(source, cfg({ with: ['moon-task'] }))).toThrow(
		'unknown group "moon-task" in "with", expected one of: libs, moon-tasks, renovate',
	);
	// A typo outside the first position is caught too.
	expect(() => canonFor(source, cfg({ with: ['libs', 'moon-task'] }))).toThrow(
		'unknown group "moon-task" in "with", expected one of: libs, moon-tasks, renovate',
	);
	// A deprecated group is accepted and turns nothing on.
	expect(canonFor(source, cfg({ with: ['renovate'] })).files).toEqual(
		canonFor(source, cfg()).files,
	);
});

test('canonFor: a catalog group with no files in the manifest stays known', () => {
	const source = fixtureSource();
	expect(source.entries.some((e) => e.group === 'libs')).toBe(false);
	expect(() => canonFor(source, cfg({ with: ['libs'] }))).not.toThrow();
});

test('canonFor: pins are the top-level string values of the canon .prototools of the profile', () => {
	const source = fixtureSource();
	expect(canonFor(source, cfg()).pins).toEqual({ node: '26.8.1', pnpm: '11.15.0' });
	expect(canonFor(source, cfg({ profile: 'sol' })).pins).toEqual({
		node: '0.0.0-fixture',
		pnpm: '0.0.0-fixture',
	});
});

test('canonFor: other top-level string pins of the canon .prototools go into pins', () => {
	const source = withPrototools('node = "26.8.1"\npnpm = "11.15.0"\nbun = "1.0.0"\n');
	expect(canonFor(source, cfg()).pins).toEqual({ node: '26.8.1', pnpm: '11.15.0', bun: '1.0.0' });
});

test('canonFor: tables and non-string values of .prototools are not pins', () => {
	const source = withPrototools(
		'node = "1.2.3"\npnpm = "4.5.6"\nretries = 3\n\n[plugins]\nx = "file://x.toml"\n',
	);
	expect(canonFor(source, cfg()).pins).toEqual({ node: '1.2.3', pnpm: '4.5.6' });
});

// A literal canon/ on disk: a manifest of entries, a dev-only catalog, two src files.
const literalCanon = (files: unknown, sources: Record<string, string> = {}): string =>
	repoDir({
		'settings.json': JSON.stringify(
			pinFree({ ...TEST_SETTINGS, rules: rulesWithout('canon-not-extended') }),
		),
		'manifest.json': JSON.stringify({ files }),
		'catalogs.json': '{ "dev": {} }',
		'files/a': 'A',
		'files/b': 'B',
		...sources,
	});

const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	src: 'files/a',
	dest: 'a.txt',
	appliesTo: ['app'],
	...over,
});

test('readCanonSource: a literal manifest without violations is read', () => {
	const { entries } = readCanonSource({
		dir: literalCanon([
			entry(),
			// One dest in different Profiles is valid: a profile has its own version of the file.
			entry({ src: 'files/b', appliesTo: ['sol', 'ops'] }),
			entry({ dest: 'seed.txt', strategy: 'create-if-absent', satisfiedBy: ['seed.json'] }),
			entry({ dest: 'v.txt', strategy: 'verbatim', group: 'g' }),
		]),
		manifest: TEST_PACKAGE_JSON,
	});
	expect(entries.map((e) => [e.dest, e.content])).toEqual([
		['a.txt', 'A'],
		['a.txt', 'B'],
		['seed.txt', 'A'],
		['v.txt', 'A'],
	]);
});

const AT = /^canon manifest: entry 0 \(a\.txt\): /.source;

const badManifests: [string, unknown, RegExp][] = [
	['a typo in appliesTo', [entry({ appliesTo: ['nod'] })], new RegExp(`${AT}.*appliesTo.*nod`)],
	['empty appliesTo', [entry({ appliesTo: [] })], new RegExp(`${AT}.*appliesTo`)],
	['appliesTo is a string', [entry({ appliesTo: 'app' })], new RegExp(`${AT}.*appliesTo`)],
	[
		'a repeated profile in appliesTo',
		[entry({ appliesTo: ['app', 'app'] })],
		new RegExp(`${AT}.*appliesTo`),
	],
	[
		'a typo in strategy',
		[entry({ strategy: 'create-if-absnt' })],
		new RegExp(`${AT}.*strategy.*create-if-absnt`),
	],
	[
		'satisfiedBy without strategy',
		[entry({ satisfiedBy: ['b.txt'] })],
		new RegExp(`${AT}.*satisfiedBy`),
	],
	[
		'satisfiedBy on verbatim',
		[entry({ strategy: 'verbatim', satisfiedBy: ['b.txt'] })],
		new RegExp(`${AT}.*satisfiedBy`),
	],
	[
		'satisfiedBy is a string',
		[entry({ strategy: 'create-if-absent', satisfiedBy: 'b.txt' })],
		new RegExp(`${AT}.*satisfiedBy`),
	],
	['an unknown entry key', [entry({ stratgy: 'verbatim' })], new RegExp(`${AT}.*stratgy`)],
	['no src', [{ dest: 'a.txt', appliesTo: ['app'] }], new RegExp(`${AT}.*src`)],
	['group is a number', [entry({ group: 1 })], new RegExp(`${AT}.*group`)],
	['empty src', [entry({ src: '' })], new RegExp(`${AT}.*src`)],
	['empty group', [entry({ group: '' })], new RegExp(`${AT}.*group`)],
	[
		// An empty satisfiedBy satisfies no name: in a manifest it is an error.
		'satisfiedBy is an empty array',
		[entry({ strategy: 'create-if-absent', satisfiedBy: [] })],
		new RegExp(`${AT}.*satisfiedBy`),
	],
	[
		'satisfiedBy has a non-string in the array',
		[entry({ strategy: 'create-if-absent', satisfiedBy: [1] })],
		new RegExp(`${AT}.*satisfiedBy`),
	],
	// An inherited name is not an entry key: `in` would let it through.
	[
		'an inherited name as an entry key',
		[entry({ constructor: 'x' })],
		new RegExp(`${AT}.*constructor`),
	],
	['empty dest', [entry({ dest: '' })], /^canon manifest: entry 0: .*dest/],
	['an entry is not an object', ['files/a'], /^canon manifest: entry 0: /],
	['files is not an array', 'files/a', /^canon manifest: "files" must be an array$/],
	[
		'dest twice in one Profile',
		[entry(), entry({ src: 'files/b', appliesTo: ['sol', 'app'] })],
		/^canon manifest: dest "a\.txt" is listed twice for profile app$/,
	],
	[
		// The consumer chooses groups: two groups with one dest will sooner or later be turned on together.
		'dest twice in one Profile under different groups',
		[entry({ group: 'g' }), entry({ src: 'files/b', group: 'h' })],
		/^canon manifest: dest "a\.txt" is listed twice for profile app$/,
	],
];

test.each(badManifests)('readCanonSource rejects a manifest: %s', (_name, files, message) => {
	expect(() => readCanonSource({ dir: literalCanon(files), manifest: TEST_PACKAGE_JSON })).toThrow(
		message,
	);
});

test('readCanonSource: a seeds key named only in satisfiedBy passes', () => {
	const seeds = { 'seed.ts': { kind: 'gitleaks' } } as const;
	const dir = repoDir({
		'settings.json': JSON.stringify(
			pinFree({ ...TEST_SETTINGS, rules: { 'canon-not-extended': { seeds } } }),
		),
		'manifest.json': JSON.stringify({
			files: [entry({ strategy: 'create-if-absent', satisfiedBy: ['seed.ts'] })],
		}),
		'catalogs.json': '{ "dev": {} }',
		'files/a': 'A',
	});
	const { settings } = readCanonSource({ dir, manifest: TEST_PACKAGE_JSON });
	expect(settings.rules['canon-not-extended']?.seeds).toStrictEqual(seeds);
});

test('readCanonSource: a seed names a dest that no manifest entry writes', () => {
	const dir = repoDir({
		'settings.json': JSON.stringify({
			...TEST_SETTINGS,
			rules: {
				...TEST_SETTINGS.rules,
				'canon-not-extended': { seeds: { '.nope.json': { kind: 'gitleaks' } } },
			},
		}),
		'manifest.json': JSON.stringify({ files: [entry()] }),
		'catalogs.json': '{ "dev": {} }',
		'files/a': 'A',
	});
	expect(() => readCanonSource({ dir, manifest: TEST_PACKAGE_JSON })).toThrow(
		'canon settings: "rules.canon-not-extended.seeds" names ".nope.json", which no manifest entry writes',
	);
});

test('manifest.json holding null: files is not an array', () => {
	const dir = repoDir({
		'settings.json': JSON.stringify(TEST_SETTINGS),
		'manifest.json': 'null',
		'catalogs.json': '{ "dev": {} }',
	});
	expect(() => readCanonSource({ dir, manifest: TEST_PACKAGE_JSON })).toThrow(
		/^canon manifest: "files" must be an array$/,
	);
});

test('a manifest violation is a plain error, not a StackConfigError, and comes before reading src', () => {
	// src does not exist: without the manifest check the read would fail with ENOENT.
	const dir = literalCanon([entry({ src: 'files/missing', appliesTo: ['nod'] })]);
	let error: unknown;
	try {
		readCanonSource({ dir, manifest: TEST_PACKAGE_JSON });
	} catch (caught) {
		error = caught;
	}
	expect(error).toBeInstanceOf(Error);
	expect(error).not.toBeInstanceOf(StackConfigError);
	expect((error as Error).message).toMatch(/^canon manifest: entry 0 \(a\.txt\): .*appliesTo/);
});

test('knownGroups: file, catalog, deprecated and rule groups without duplicates, in alphabetical order', () => {
	expect(
		knownGroups({
			groups: { files: ['knip', 'moon-tasks'], catalogs: ['libs', 'knip'] },
			settings: { ...TEST_SETTINGS, groups: ['peers'], deprecatedGroups: { renovate: 'why' } },
		}),
	).toEqual(['knip', 'libs', 'moon-tasks', 'peers', 'renovate']);
});

const deprecatedDir = (name: string): string =>
	repoDir({
		'settings.json': JSON.stringify({ ...TEST_SETTINGS, deprecatedGroups: { [name]: 'why' } }),
		'manifest.json': JSON.stringify({ files: [entry({ group: 'knip' })] }),
		'catalogs.json': '{ "dev": {}, "libs": {} }',
		'files/a': 'A',
	});

test.each(['knip', 'libs'])(
	'a deprecated name %s matching a file or catalog group is a canon package error',
	(name) => {
		let error: unknown;
		try {
			readCanonSource({ dir: deprecatedDir(name), manifest: TEST_PACKAGE_JSON });
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(StackConfigError);
		expect((error as Error).message).toBe(
			`canon settings: "deprecatedGroups" names "${name}", which the canon also offers`,
		);
	},
);

test('canonFor: a rule group the canon does not offer is an unknown group in with', () => {
	const source = fixtureSource();
	const only = { ...source, settings: { ...source.settings, groups: ['repo-rules' as const] } };
	expect(() => canonFor(only, cfg({ with: ['peers'] }))).toThrow(StackConfigError);
	expect(() => canonFor(only, cfg({ with: ['peers'] }))).toThrow(
		'unknown group "peers" in "with", expected one of: libs, moon-tasks, renovate, repo-rules',
	);
});

test('canonFor: a file group named like a rule group arrives, the rule is not enabled', () => {
	const source = fixtureSource();
	const peersFile = {
		src: 'files/peers',
		dest: 'peers.txt',
		appliesTo: ['app'],
		group: 'peers',
		content: 'P',
	};
	const s = {
		...source,
		entries: [...source.entries, peersFile],
		groups: { ...source.groups, files: [...source.groups.files, 'peers'] },
	};
	const canon = canonFor(s, cfg({ with: ['peers'] }));
	expect(canon.rules).toStrictEqual([]);
	expect(canon.files.map((f) => f.dest)).toContain('peers.txt');
});

test('canonFor: the order of Canon.rules follows RULE_GROUPS, not the order of the settings groups', () => {
	const source = fixtureSource();
	const s = {
		...source,
		settings: { ...source.settings, groups: ['guardrails', 'repo-rules', 'peers'] as const },
	};
	expect(canonFor(s, cfg({ with: ['guardrails', 'peers'] })).rules).toStrictEqual([
		'peers',
		'guardrails',
	]);
});

test('canonFor: a foreign canon offers its own groups, peers in with is rejected', () => {
	expect(() => canonFor(acmeSource(), { profile: 'web', with: ['peers'], exceptions: [] })).toThrow(
		'unknown group "peers" in "with", expected one of: repo-rules',
	);
});

const acmeDir = (files: unknown): string =>
	repoDir({
		'settings.json': JSON.stringify(
			pinFree({ ...ACME_SETTINGS, rules: rulesWithout('canon-not-extended') }),
		),
		'manifest.json': JSON.stringify({ files }),
		'catalogs.json': '{ "dev": {} }',
		'files/a': 'A',
	});

test('the manifest appliesTo is checked against the settings profiles', () => {
	const a = (appliesTo: string[]) => ({ src: 'files/a', dest: 'a', appliesTo });
	expect(
		readCanonSource({ dir: acmeDir([a(['web'])]), manifest: ACME_PACKAGE_JSON }).entries,
	).toHaveLength(1);
	expect(() =>
		readCanonSource({ dir: acmeDir([a(['app'])]), manifest: ACME_PACKAGE_JSON }),
	).toThrow(
		'canon manifest: entry 0 (a): "appliesTo" has "app": expected each of web, chain at most once',
	);
	expect(() =>
		readCanonSource({
			dir: acmeDir([a(['chain']), a(['web', 'chain'])]),
			manifest: ACME_PACKAGE_JSON,
		}),
	).toThrow('canon manifest: dest "a" is listed twice for profile chain');
});

const block = (over: Record<string, unknown> = {}): Record<string, unknown> =>
	entry({ dest: 'a.md', strategy: 'block', ...over });

const readEntries = (files: unknown, sources?: Record<string, string>) =>
	readCanonSource({ dir: literalCanon(files, sources), manifest: TEST_PACKAGE_JSON }).entries;

test('readCanonSource: block accepts satisfiedBy', () => {
	expect(
		readEntries([block({ satisfiedBy: ['b.md', 'c.md'] })]).map((e) => [
			e.dest,
			e.strategy,
			e.satisfiedBy,
		]),
	).toStrictEqual([['a.md', 'block', ['b.md', 'c.md']]]);
});

test.each<[string, Record<string, unknown>]>([
	['dest is not .md', block({ dest: 'a.txt' })],
	['a satisfiedBy path is not .md', block({ satisfiedBy: ['b.md', 'b.txt'] })],
])('readCanonSource rejects block: %s', (_name, bad) => {
	expect(() => readEntries([bad])).toThrow(
		/^canon manifest: entry 0 \(a\.(txt|md)\): "block" needs \.md files$/,
	);
});

test.each<[string, string[]]>([
	['dest repeated in satisfiedBy', ['a.md']],
	['a path twice in satisfiedBy', ['b.md', 'b.md']],
])('readCanonSource rejects block: %s', (_name, satisfiedBy) => {
	expect(() => readEntries([block({ satisfiedBy })])).toThrow(
		/^canon manifest: entry 0 \(a\.md\): "block" repeats a path$/,
	);
});

test('readCanonSource: a seed with a repeated path passes as before: only block forbids it', () => {
	const seed = entry({ strategy: 'create-if-absent', satisfiedBy: ['a.txt'] });
	expect(readEntries([seed])).toHaveLength(1);
});

// A foreign entry: a seed, which is allowed to have satisfiedBy.
const other = (dest: string, satisfiedBy?: string[]): Record<string, unknown> =>
	entry({ src: 'files/b', dest, strategy: 'create-if-absent', satisfiedBy });

const sharedPaths: [string, Record<string, unknown>, Record<string, unknown>][] = [
	['dest — dest', block({ dest: 'x.md' }), other('x.md')],
	['a block dest and a satisfiedBy', block({ dest: 'x.md' }), other('o.md', ['x.md'])],
	['a block satisfiedBy and a dest', block({ satisfiedBy: ['x.md'] }), other('x.md')],
	['satisfiedBy — satisfiedBy', block({ satisfiedBy: ['x.md'] }), other('o.md', ['x.md'])],
];

test.each(sharedPaths)(
	'readCanonSource: a block path taken by another entry, in both orders: %s',
	(_name, mine, theirs) => {
		for (const files of [
			[mine, theirs],
			[theirs, mine],
		]) {
			expect(() => readEntries(files)).toThrow(
				`canon manifest: path "x.md" of "block" entry ${String(mine.dest)} is also a path of entry ${String(theirs.dest)} for profile app`,
			);
		}
	},
);

test('readCanonSource: the same block path in different profiles passes', () => {
	const files = [block(), block({ src: 'files/b', appliesTo: ['sol'] })];
	expect(readEntries(files).map((e) => e.content)).toStrictEqual(['A', 'B']);
});

test('readCanonSource: a marker in the src of a block entry is an error with the src and the line', () => {
	const sources = { 'files/a': 'text\n<!-- END:acme -->\n' };
	expect(() => readEntries([block()], sources)).toThrow(
		/^canon manifest: src "files\/a" of a "block" entry has a marker line: <!-- END:acme -->$/,
	);
	// Outside block a marker is ordinary file text.
	expect(readEntries([entry()], sources)).toHaveLength(1);
});
