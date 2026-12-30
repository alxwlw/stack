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

// Источник-литерал: с диска ничего не читается, canonFor получает канон значением.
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

// Источник с подменённым содержимым записи files/prototools.
function withPrototools(content: string): CanonSource {
	const source = fixtureSource();
	return {
		...source,
		entries: source.entries.map((e) => (e.src === 'files/prototools' ? { ...e, content } : e)),
	};
}

test('canonFor: файлы профиля с содержимым и стратегией; чужой профиль и чужая группа не приезжают', () => {
	expect(canonFor(fixtureSource(), cfg()).files).toEqual([
		{ dest: '.editorconfig', content: 'root = true\n' },
		{ dest: '.gitleaks.toml', content: '[extend]\n', strategy: 'create-if-absent' },
		{ dest: '.prototools', content: PROTOTOOLS },
	]);
});

test('canonFor: файл группы приезжает только при with', () => {
	const source = fixtureSource();
	const dests = (c: StackConfig) => canonFor(source, c).files.map((f) => f.dest);
	expect(dests(cfg())).not.toContain('.moon/tasks/stack.yml');
	expect(dests(cfg({ with: ['moon-tasks'] }))).toContain('.moon/tasks/stack.yml');
});

test('canonFor: каталоги — dev всегда, группа только при with', () => {
	const source = fixtureSource();
	const dev = { oxlint: '1.83.0', typescript: '7.0.2' };
	expect(canonFor(source, cfg()).catalogs).toEqual({ dev });
	const withGroups = canonFor(source, cfg({ with: ['libs'] })).catalogs;
	expect(Object.keys(withGroups)).toEqual(['dev', 'libs']);
	expect(withGroups).toEqual({ dev, libs: { react: '19.2.7' } });
});

test('canonFor: неизвестная группа в with — StackConfigError с её именем и списком допустимых', () => {
	const source = fixtureSource();
	expect(() => canonFor(source, cfg({ with: ['moon-task'] }))).toThrow(StackConfigError);
	expect(() => canonFor(source, cfg({ with: ['moon-task'] }))).toThrow(
		'unknown group "moon-task" in "with", expected one of: libs, moon-tasks, renovate',
	);
	// Опечатка не в первой позиции тоже ловится.
	expect(() => canonFor(source, cfg({ with: ['libs', 'moon-task'] }))).toThrow(
		'unknown group "moon-task" in "with", expected one of: libs, moon-tasks, renovate',
	);
	// Устаревшая группа принимается и ничего не включает.
	expect(canonFor(source, cfg({ with: ['renovate'] })).files).toEqual(
		canonFor(source, cfg()).files,
	);
});

test('canonFor: группа каталога без файлов в манифесте остаётся известной', () => {
	const source = fixtureSource();
	expect(source.entries.some((e) => e.group === 'libs')).toBe(false);
	expect(() => canonFor(source, cfg({ with: ['libs'] }))).not.toThrow();
});

test('canonFor: пины — строковые значения верхнего уровня канон-.prototools своего профиля', () => {
	const source = fixtureSource();
	expect(canonFor(source, cfg()).pins).toEqual({ node: '26.8.1', pnpm: '11.15.0' });
	expect(canonFor(source, cfg({ profile: 'sol' })).pins).toEqual({
		node: '0.0.0-fixture',
		pnpm: '0.0.0-fixture',
	});
});

test('canonFor: прочие строковые пины верхнего уровня канон-.prototools попадают в pins', () => {
	const source = withPrototools('node = "26.8.1"\npnpm = "11.15.0"\nbun = "1.0.0"\n');
	expect(canonFor(source, cfg()).pins).toEqual({ node: '26.8.1', pnpm: '11.15.0', bun: '1.0.0' });
});

test('canonFor: таблицы и нестроковые значения .prototools — не пины', () => {
	const source = withPrototools(
		'node = "1.2.3"\npnpm = "4.5.6"\nretries = 3\n\n[plugins]\nx = "file://x.toml"\n',
	);
	expect(canonFor(source, cfg()).pins).toEqual({ node: '1.2.3', pnpm: '4.5.6' });
});

// Литеральный canon/ на диске: manifest из записей, каталог только dev, два src-файла.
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

test('readCanonSource: литеральный manifest без нарушений читается', () => {
	const { entries } = readCanonSource({
		dir: literalCanon([
			entry(),
			// Один dest в разных Profile — законно: у профиля своя версия файла.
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
	['опечатка в appliesTo', [entry({ appliesTo: ['nod'] })], new RegExp(`${AT}.*appliesTo.*nod`)],
	['пустой appliesTo', [entry({ appliesTo: [] })], new RegExp(`${AT}.*appliesTo`)],
	['appliesTo — строка', [entry({ appliesTo: 'app' })], new RegExp(`${AT}.*appliesTo`)],
	[
		'повтор профиля в appliesTo',
		[entry({ appliesTo: ['app', 'app'] })],
		new RegExp(`${AT}.*appliesTo`),
	],
	[
		'опечатка в strategy',
		[entry({ strategy: 'create-if-absnt' })],
		new RegExp(`${AT}.*strategy.*create-if-absnt`),
	],
	[
		'satisfiedBy без strategy',
		[entry({ satisfiedBy: ['b.txt'] })],
		new RegExp(`${AT}.*satisfiedBy`),
	],
	[
		'satisfiedBy у verbatim',
		[entry({ strategy: 'verbatim', satisfiedBy: ['b.txt'] })],
		new RegExp(`${AT}.*satisfiedBy`),
	],
	[
		'satisfiedBy — строка',
		[entry({ strategy: 'create-if-absent', satisfiedBy: 'b.txt' })],
		new RegExp(`${AT}.*satisfiedBy`),
	],
	['неизвестный ключ записи', [entry({ stratgy: 'verbatim' })], new RegExp(`${AT}.*stratgy`)],
	['нет src', [{ dest: 'a.txt', appliesTo: ['app'] }], new RegExp(`${AT}.*src`)],
	['group — число', [entry({ group: 1 })], new RegExp(`${AT}.*group`)],
	['пустой src', [entry({ src: '' })], new RegExp(`${AT}.*src`)],
	['пустой group', [entry({ group: '' })], new RegExp(`${AT}.*group`)],
	[
		// Пустой satisfiedBy не закрывает ни одного имени: в manifest это ошибка.
		'satisfiedBy — пустой массив',
		[entry({ strategy: 'create-if-absent', satisfiedBy: [] })],
		new RegExp(`${AT}.*satisfiedBy`),
	],
	[
		'satisfiedBy — не строка в массиве',
		[entry({ strategy: 'create-if-absent', satisfiedBy: [1] })],
		new RegExp(`${AT}.*satisfiedBy`),
	],
	// Унаследованное имя не ключ записи: `in` пропустил бы его.
	[
		'унаследованное имя как ключ записи',
		[entry({ constructor: 'x' })],
		new RegExp(`${AT}.*constructor`),
	],
	['пустой dest', [entry({ dest: '' })], /^canon manifest: entry 0: .*dest/],
	['запись — не объект', ['files/a'], /^canon manifest: entry 0: /],
	['files — не массив', 'files/a', /^canon manifest: "files" must be an array$/],
	[
		'dest дважды в одном Profile',
		[entry(), entry({ src: 'files/b', appliesTo: ['sol', 'app'] })],
		/^canon manifest: dest "a\.txt" is listed twice for profile app$/,
	],
	[
		// Группы выбирает потребитель: две группы с одним dest рано или поздно включат вместе.
		'dest дважды в одном Profile при разных group',
		[entry({ group: 'g' }), entry({ src: 'files/b', group: 'h' })],
		/^canon manifest: dest "a\.txt" is listed twice for profile app$/,
	],
];

test.each(badManifests)('readCanonSource отклоняет manifest: %s', (_name, files, message) => {
	expect(() => readCanonSource({ dir: literalCanon(files), manifest: TEST_PACKAGE_JSON })).toThrow(
		message,
	);
});

test('readCanonSource: ключ seeds, названный только в satisfiedBy, проходит', () => {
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

test('readCanonSource: засев называет dest, которого не пишет ни одна запись манифеста', () => {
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

test('manifest.json с текстом null — files не массив', () => {
	const dir = repoDir({
		'settings.json': JSON.stringify(TEST_SETTINGS),
		'manifest.json': 'null',
		'catalogs.json': '{ "dev": {} }',
	});
	expect(() => readCanonSource({ dir, manifest: TEST_PACKAGE_JSON })).toThrow(
		/^canon manifest: "files" must be an array$/,
	);
});

test('нарушение manifest — обычная ошибка, не StackConfigError, и раньше чтения src', () => {
	// src не существует: без проверки manifest чтение упало бы на ENOENT.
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

test('knownGroups: файловые, каталожные, устаревшие группы и группы правил — без повторов, по алфавиту', () => {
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
	'устаревшее имя %s совпадает с файловой или каталожной группой — ошибка пакета канона',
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

test('canonFor: группа правил, которой канон не предлагает, — неизвестная группа в with', () => {
	const source = fixtureSource();
	const only = { ...source, settings: { ...source.settings, groups: ['repo-rules' as const] } };
	expect(() => canonFor(only, cfg({ with: ['peers'] }))).toThrow(StackConfigError);
	expect(() => canonFor(only, cfg({ with: ['peers'] }))).toThrow(
		'unknown group "peers" in "with", expected one of: libs, moon-tasks, renovate, repo-rules',
	);
});

test('canonFor: файловая группа с именем группы правил приезжает, правило не включено', () => {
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

test('canonFor: порядок Canon.rules — RULE_GROUPS, а не порядок groups настроек', () => {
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

test('canonFor: чужой канон предлагает свои группы — peers в with отклонён', () => {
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

test('appliesTo манифеста проверяется по профилям настроек', () => {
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

test('readCanonSource: block принимает satisfiedBy', () => {
	expect(
		readEntries([block({ satisfiedBy: ['b.md', 'c.md'] })]).map((e) => [
			e.dest,
			e.strategy,
			e.satisfiedBy,
		]),
	).toStrictEqual([['a.md', 'block', ['b.md', 'c.md']]]);
});

test.each<[string, Record<string, unknown>]>([
	['dest не .md', block({ dest: 'a.txt' })],
	['путь satisfiedBy не .md', block({ satisfiedBy: ['b.md', 'b.txt'] })],
])('readCanonSource отклоняет block: %s', (_name, bad) => {
	expect(() => readEntries([bad])).toThrow(
		/^canon manifest: entry 0 \(a\.(txt|md)\): "block" needs \.md files$/,
	);
});

test.each<[string, string[]]>([
	['dest повторён в satisfiedBy', ['a.md']],
	['путь дважды в satisfiedBy', ['b.md', 'b.md']],
])('readCanonSource отклоняет block: %s', (_name, satisfiedBy) => {
	expect(() => readEntries([block({ satisfiedBy })])).toThrow(
		/^canon manifest: entry 0 \(a\.md\): "block" repeats a path$/,
	);
});

test('readCanonSource: засев с повтором пути проходит, как прежде: запрет только у block', () => {
	const seed = entry({ strategy: 'create-if-absent', satisfiedBy: ['a.txt'] });
	expect(readEntries([seed])).toHaveLength(1);
});

// Чужая запись: засев, которому satisfiedBy разрешён.
const other = (dest: string, satisfiedBy?: string[]): Record<string, unknown> =>
	entry({ src: 'files/b', dest, strategy: 'create-if-absent', satisfiedBy });

const sharedPaths: [string, Record<string, unknown>, Record<string, unknown>][] = [
	['dest — dest', block({ dest: 'x.md' }), other('x.md')],
	['dest блока — satisfiedBy', block({ dest: 'x.md' }), other('o.md', ['x.md'])],
	['satisfiedBy блока — dest', block({ satisfiedBy: ['x.md'] }), other('x.md')],
	['satisfiedBy — satisfiedBy', block({ satisfiedBy: ['x.md'] }), other('o.md', ['x.md'])],
];

test.each(sharedPaths)(
	'readCanonSource: путь block занят другой записью в обоих порядках: %s',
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

test('readCanonSource: тот же путь block в разных профилях проходит', () => {
	const files = [block(), block({ src: 'files/b', appliesTo: ['sol'] })];
	expect(readEntries(files).map((e) => e.content)).toStrictEqual(['A', 'B']);
});

test('readCanonSource: метка в src записи block — ошибка с src и строкой', () => {
	const sources = { 'files/a': 'text\n<!-- END:acme -->\n' };
	expect(() => readEntries([block()], sources)).toThrow(
		/^canon manifest: src "files\/a" of a "block" entry has a marker line: <!-- END:acme -->$/,
	);
	// Вне block метка — обычный текст файла.
	expect(readEntries([entry()], sources)).toHaveLength(1);
});
