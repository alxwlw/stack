import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { checkRepo, syncRepo } from './check.ts';
import { type Exception, holdsItem, resolve, SUPPRESSIBLE } from './exceptions.ts';
import type { Finding, FindingCode } from './findings.ts';
import { catalogRefsFiles, repoDir, testCanon } from './testkit.ts';
import { TEST_SETTINGS } from './testkit-sources.ts';

const W = '.github/workflows/ci.yml';
const pin: Finding = { code: 'action-input-pin', target: W, file: W, message: 'm' };
const copy: Finding = { code: 'toolchain-pin', target: W, file: W, message: 'm' };
const narrow: Exception = { file: W, rule: 'action-input-pin', reason: 'держим foundry' };

test('суженное исключение держит находку своего правила и не держит другую того же файла', () => {
	expect(resolve([copy, pin], [narrow])).toStrictEqual({
		findings: [copy, { ...pin, suppressedBy: narrow }],
		stale: [],
	});
});

test('исключение без поля держит обе находки файла, как раньше', () => {
	const wide: Exception = { file: W, reason: 'всё держим' };
	expect(resolve([copy, pin], [wide])).toStrictEqual({
		findings: [
			{ ...copy, suppressedBy: wide },
			{ ...pin, suppressedBy: wide },
		],
		stale: [],
	});
});

test('суженное исключение без находки своего правила протухает и называет правило', () => {
	expect(resolve([copy], [narrow]).stale).toStrictEqual([
		{
			code: 'stale-exception',
			target: W,
			message: 'exception for "action-input-pin" no longer covers anything: держим foundry',
		},
	]);
});

test('исключение без поля, протухшее, говорит прежним текстом', () => {
	expect(resolve([], [{ file: W, reason: 'r' }]).stale.map((f) => f.message)).toStrictEqual([
		'exception no longer covers anything: r',
	]);
});

test('форма { file } и форма { file, rule } для одного файла: держат обе, показано первое, протухшего нет', () => {
	const wide: Exception = { file: W, reason: 'всё' };
	const out = resolve([pin], [wide, narrow]);
	expect(out).toStrictEqual({ findings: [{ ...pin, suppressedBy: wide }], stale: [] });
	expect(resolve([pin], [narrow, wide]).findings).toStrictEqual([{ ...pin, suppressedBy: narrow }]);
});

test('rule, которому форма адреса не подходит, ничего не держит и протухает', () => {
	const odd: Exception = { file: W, rule: 'catalog-drift', reason: 'r' };
	const out = resolve([pin, copy], [odd]);
	expect(out.findings).toStrictEqual([pin, copy]);
	expect(out.stale.map((f) => f.message)).toStrictEqual([
		'exception for "catalog-drift" no longer covers anything: r',
	]);
});

const drift: Finding = {
	code: 'catalog-drift',
	target: 'catalogs.dev.vitest',
	message: 'm',
	catalog: 'dev',
	name: 'vitest',
};
const inline: Finding = {
	code: 'inline-version',
	target: 'package.json:vitest',
	message: 'm',
	name: 'vitest',
};

test('{ catalog, name, rule } держит дрейф записи и не держит inline-version того же пакета', () => {
	const only: Exception = { catalog: 'dev', name: 'vitest', rule: 'catalog-drift', reason: 'r' };
	expect(resolve([drift, inline], [only])).toStrictEqual({
		findings: [{ ...drift, suppressedBy: only }, inline],
		stale: [],
	});
	const wide: Exception = { catalog: 'dev', name: 'vitest', reason: 'r' };
	expect(resolve([drift, inline], [wide]).findings.map((f) => f.suppressedBy)).toStrictEqual([
		wide,
		wide,
	]);
});

test('SUPPRESSIBLE — коды таблицы адресов без неудерживаемых, в её порядке', () => {
	expect(SUPPRESSIBLE.slice(0, 3)).toStrictEqual(['file-drift', 'file-missing', 'catalog-drift']);
	expect(SUPPRESSIBLE).toContain('action-input-pin');
	expect(SUPPRESSIBLE).not.toContain('engines-node');
	expect(SUPPRESSIBLE).not.toContain('stale-exception');
});

test('holdsItem: суженное держит файл и запись только кодом их состояния', () => {
	const at = (present: boolean) => ({ file: '.prototools', present });
	const entry = (present: boolean) => ({ catalog: 'dev', name: 'vitest', present, needed: true });
	const f = (rule?: FindingCode): Exception => ({ file: '.prototools', rule, reason: 'r' });
	const c = (rule?: FindingCode): Exception => ({
		catalog: 'dev',
		name: 'vitest',
		rule,
		reason: 'r',
	});
	expect(holdsItem([f('file-drift')], at(true))).toBe(true);
	expect(holdsItem([f('file-drift')], at(false))).toBe(false);
	expect(holdsItem([f('file-missing')], at(false))).toBe(true);
	expect(holdsItem([f('file-missing')], at(true))).toBe(false);
	expect(holdsItem([f('package-manager')], at(true))).toBe(false);
	expect(holdsItem([f()], at(true))).toBe(true);
	expect(holdsItem([f()], at(false))).toBe(true);
	expect(holdsItem([c('catalog-drift')], entry(true))).toBe(true);
	expect(holdsItem([c('catalog-drift')], entry(false))).toBe(false);
	expect(holdsItem([c('catalog-missing')], entry(false))).toBe(true);
	expect(holdsItem([c('catalog-missing')], entry(true))).toBe(false);
	expect(holdsItem([c('release-age-exclude')], entry(true))).toBe(false);
	expect(holdsItem([c()], entry(true))).toBe(true);
	expect(holdsItem([c()], entry(false))).toBe(true);
	expect(holdsItem([{ ...c(), name: 'other' }], entry(true))).toBe(false);
});

test('holdsItem: состояние записи неизвестно — держит исключение, суженное до любого из двух кодов', () => {
	const c = (rule: FindingCode): Exception => ({ catalog: 'd', name: 'n', rule, reason: 'r' });
	const entry = { catalog: 'd', name: 'n', present: undefined, needed: true };
	expect(holdsItem([c('catalog-drift')], entry)).toBe(true);
	expect(holdsItem([c('catalog-missing')], entry)).toBe(true);
	expect(holdsItem([c('release-age-exclude')], entry)).toBe(false);
});

test.each<[boolean | undefined, boolean | undefined, FindingCode[]]>([
	[true, true, ['catalog-drift']],
	[true, false, ['catalog-unused']],
	[true, undefined, ['catalog-drift', 'catalog-unused']],
	[false, true, ['catalog-missing']],
	[false, false, ['catalog-missing']],
	[undefined, true, ['catalog-drift', 'catalog-missing']],
	[undefined, undefined, ['catalog-drift', 'catalog-missing', 'catalog-unused']],
])('holdsItem: запись есть — %p, нужна — %p: держат коды %j', (present, needed, codes) => {
	const all: FindingCode[] = ['catalog-drift', 'catalog-missing', 'catalog-unused'];
	const held = [...all, 'inline-version' as const].filter((rule) =>
		holdsItem([{ catalog: 'd', name: 'n', rule, reason: 'r' }], {
			catalog: 'd',
			name: 'n',
			present,
			needed,
		}),
	);
	expect(held).toStrictEqual(codes);
});

test('holdsItem: тот же пакет в другом каталоге запись не держит', () => {
	const other: Exception = { catalog: 'libs', name: 'vitest', reason: 'r' };
	const entry = { catalog: 'dev', name: 'vitest', present: true, needed: true };
	expect(holdsItem([other], entry)).toBe(false);
});

const FOUNDRY = {
	tool: 'foundry',
	action: 'foundry-rs/foundry-toolchain',
	input: 'version',
	prefix: 'v',
	version: '1.10.1',
} as const;
const TEXT = [
	'jobs:',
	'  a:',
	'    steps:',
	'      - uses: oven-sh/setup-bun@v2',
	'        with:',
	'          bun-version: 1.4.1',
	'      - uses: foundry-rs/foundry-toolchain@v1',
	'        with:',
	'          version: v1.10.0',
	'',
].join('\n');
const both = () =>
	testCanon({
		pins: { node: '25.4.1', pnpm: '10.99.0', bun: '1.4.5' },
		settings: {
			...TEST_SETTINGS,
			rules: { 'toolchain-pin': {}, 'action-input-pin': { pins: [FOUNDRY] } },
		},
	});

test('на диске: суженное исключение чинит копию bun и оставляет foundry; повторный check чист', () => {
	const dir = repoDir({ [W]: TEXT });
	const synced = syncRepo(dir, both(), [narrow]);
	expect(synced.applied.map((d) => d.code)).toStrictEqual(['toolchain-pin']);
	expect(synced.held.map((d) => d.code)).toStrictEqual(['action-input-pin']);
	expect(readFileSync(join(dir, W), 'utf8')).toBe(TEXT.replace('1.4.1', '1.4.5'));
	const after = checkRepo(dir, both(), [narrow]).findings;
	expect(after.filter((f) => f.suppressedBy === undefined)).toStrictEqual([]);
	expect(after.map((f) => f.code)).toStrictEqual(['action-input-pin']);
});

test('на диске: исключение без поля оставляет файл без изменений ни на байт', () => {
	const dir = repoDir({ [W]: TEXT });
	const wide: Exception = { file: W, reason: 'всё' };
	expect(syncRepo(dir, both(), [wide]).applied).toStrictEqual([]);
	expect(readFileSync(join(dir, W), 'utf8')).toBe(TEXT);
});

const TOOLCHAIN = () =>
	testCanon({
		pins: { node: '26.13.1', pnpm: '12.21.0' },
		files: [{ dest: '.prototools', content: 'node = "26.13.1"\npnpm = "12.21.0"\n' }],
		settings: { ...TEST_SETTINGS, rules: { 'toolchain-pin': {} } },
	});

test('на диске: file-missing над существующим .prototools не держит его, копии идут за каноном с первого sync', () => {
	const dir = repoDir({
		'.prototools': 'node = "24.11.0"\n',
		Dockerfile: 'FROM node:26.13.1-slim\n',
	});
	const hold: Exception[] = [{ file: '.prototools', rule: 'file-missing', reason: 'r' }];
	syncRepo(dir, TOOLCHAIN(), hold);
	expect(readFileSync(join(dir, 'Dockerfile'), 'utf8')).toBe('FROM node:26.13.1-slim\n');
	expect(syncRepo(dir, TOOLCHAIN(), hold).applied).toStrictEqual([]);
});

test('на диске: file-drift над отсутствующим .prototools не держит его, копии исправлены с первого sync', () => {
	const dir = repoDir({ Dockerfile: 'FROM node:24-slim\n' });
	const hold: Exception[] = [{ file: '.prototools', rule: 'file-drift', reason: 'r' }];
	syncRepo(dir, TOOLCHAIN(), hold);
	expect(readFileSync(join(dir, 'Dockerfile'), 'utf8')).toBe('FROM node:26-slim\n');
	expect(syncRepo(dir, TOOLCHAIN(), hold).applied).toStrictEqual([]);
});

const IMAGE = {
	image: 'example.test/tool',
	tagPrefix: 'v',
	catalog: 'dev',
	package: 'tool-pkg',
};
const IMAGES = () =>
	testCanon({
		pins: { node: '26.13.1' },
		catalogs: { dev: { 'tool-pkg': '1.66.1' } },
		settings: { ...TEST_SETTINGS, rules: { 'toolchain-pin': { images: [IMAGE] } } },
	});
// Ссылки на записи канона: на записи без ссылки исключения стоят в тестах catalog-unused.
const REFS = catalogRefsFiles(IMAGES());
const entryOf = (dir: string) => readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8');

test('на диске: catalog-missing над расходящейся записью её не держит, тег идёт за каталогом в том же sync', () => {
	const dir = repoDir({
		...REFS,
		'pnpm-workspace.yaml': 'catalogs:\n  dev:\n    tool-pkg: 1.60.0\n',
		'a.Dockerfile': 'FROM example.test/tool:v1.60.0\n',
	});
	const hold: Exception[] = [
		{ catalog: 'dev', name: 'tool-pkg', rule: 'catalog-missing', reason: 'r' },
	];
	syncRepo(dir, IMAGES(), hold);
	expect(entryOf(dir)).toContain('tool-pkg: 1.66.1');
	expect(readFileSync(join(dir, 'a.Dockerfile'), 'utf8')).toBe('FROM example.test/tool:v1.66.1\n');
});

test('на диске: catalog-drift над отсутствующей записью её не держит, тег идёт за каталогом в том же sync', () => {
	const dir = repoDir({
		...REFS,
		'pnpm-workspace.yaml': 'catalogs:\n  dev:\n    other: 1.0.0\n',
		'a.Dockerfile': 'FROM example.test/tool:v1.60.0\n',
	});
	const hold: Exception[] = [
		{ catalog: 'dev', name: 'tool-pkg', rule: 'catalog-drift', reason: 'r' },
	];
	syncRepo(dir, IMAGES(), hold);
	expect(entryOf(dir)).toContain('tool-pkg: 1.66.1');
	expect(readFileSync(join(dir, 'a.Dockerfile'), 'utf8')).toBe('FROM example.test/tool:v1.66.1\n');
});

test('на диске без rule: те же четыре состояния ведут себя как раньше — файл и запись держатся', () => {
	const whole: Exception[] = [{ file: '.prototools', reason: 'r' }];
	const present = repoDir({
		'.prototools': 'node = "24.11.0"\n',
		Dockerfile: 'FROM node:24-slim\n',
	});
	syncRepo(present, TOOLCHAIN(), whole);
	expect(readFileSync(join(present, 'Dockerfile'), 'utf8')).toBe('FROM node:24-slim\n');
	const absent = repoDir({ Dockerfile: 'FROM node:24-slim\n' });
	syncRepo(absent, TOOLCHAIN(), whole);
	expect(readFileSync(join(absent, 'Dockerfile'), 'utf8')).toBe('FROM node:24-slim\n');
	const held: Exception[] = [{ catalog: 'dev', name: 'tool-pkg', reason: 'r' }];
	for (const ws of [
		'catalogs:\n  dev:\n    tool-pkg: 1.60.0\n',
		'catalogs:\n  dev:\n    other: 1.0.0\n',
	]) {
		const dir = repoDir({
			...REFS,
			'pnpm-workspace.yaml': ws,
			'a.Dockerfile': 'FROM example.test/tool:v1.60.0\n',
		});
		syncRepo(dir, IMAGES(), held);
		expect(readFileSync(join(dir, 'a.Dockerfile'), 'utf8')).toBe(
			'FROM example.test/tool:v1.60.0\n',
		);
	}
});

const readTag = (dir: string) => readFileSync(join(dir, 'a.Dockerfile'), 'utf8');
const TAG = 'FROM example.test/tool:v1.60.0\n';
const entryHold = (rule: FindingCode): Exception[] => [
	{ catalog: 'dev', name: 'tool-pkg', rule, reason: 'r' },
];

test.each([
	['catalog-drift', TAG],
	['catalog-missing', TAG],
	['release-age-exclude', 'FROM example.test/tool:v1.66.1\n'],
] as const)(
	'на диске: workspace не разобран, rule %s — состояние записи неизвестно',
	(rule, tag) => {
		const dir = repoDir({
			...REFS,
			'pnpm-workspace.yaml':
				'<<<<<<< ours\ncatalogs:\n  dev:\n    tool-pkg: 1.60.0\n=======\n>>>>>>> theirs\n',
			'a.Dockerfile': TAG,
		});
		syncRepo(dir, IMAGES(), entryHold(rule));
		expect(readTag(dir)).toBe(tag);
	},
);

test.each([
	['catalog-missing', TAG],
	['catalog-drift', 'FROM example.test/tool:v1.66.1\n'],
] as const)('на диске: запись с пустым значением считается отсутствующей, rule %s', (rule, tag) => {
	const dir = repoDir({
		...REFS,
		'pnpm-workspace.yaml': 'catalogs:\n  dev:\n    tool-pkg:\n',
		'a.Dockerfile': TAG,
	});
	syncRepo(dir, IMAGES(), entryHold(rule));
	expect(readTag(dir)).toBe(tag);
});

test('на диске: .prototools — каталог: файл «отсутствует», суженное до file-drift его не держит, копии сверяются с каноном', () => {
	const dir = repoDir({ '.prototools/keep': '', Dockerfile: 'FROM node:24-slim\n' });
	const found = checkRepo(dir, TOOLCHAIN(), [
		{ file: '.prototools', rule: 'file-drift', reason: 'r' },
	]).findings;
	const open = found.filter((f) => f.suppressedBy === undefined).map((f) => f.code);
	expect(open).toContain('file-missing');
	expect(open).toContain('stale-exception');
	expect(open).toContain('toolchain-pin');
});

test('на диске: репозиторий без pnpm-workspace.yaml — запись «отсутствует», catalog-drift её не держит', () => {
	const dir = repoDir({ 'a.Dockerfile': TAG });
	syncRepo(dir, IMAGES(), entryHold('catalog-drift'));
	expect(readTag(dir)).toBe('FROM example.test/tool:v1.66.1\n');
});

const NEWER = 'FROM example.test/tool:v1.66.1\n';

// Записи без ссылки: `present` — файл, в котором запись есть.
const present = 'catalogs:\n  dev:\n    tool-pkg: 1.60.0\n';
const codesOf = (dir: string, exceptions: Exception[]) =>
	checkRepo(dir, IMAGES(), exceptions).findings.map((f) => [f.code, f.suppressedBy?.reason]);

test.each([
	['без rule', { catalog: 'dev', name: 'tool-pkg', reason: 'r' }],
	['rule catalog-unused', entryHold('catalog-unused')[0] as Exception],
])('на диске: исключение %s держит catalog-unused — запись и тег на месте', (_, e) => {
	const dir = repoDir({ 'pnpm-workspace.yaml': present, 'a.Dockerfile': TAG });
	const { applied, held } = syncRepo(dir, IMAGES(), [e]);
	expect(applied).toStrictEqual([]);
	expect(held.map((d) => d.code)).toStrictEqual(['catalog-unused']);
	expect(entryOf(dir)).toBe(present);
	expect(readTag(dir)).toBe(TAG);
	expect(codesOf(dir, [e])).toStrictEqual([['catalog-unused', 'r']]);
});

test('на диске: catalog-drift над ненужной записью её не держит — запись удалена, тег ушёл в том же sync', () => {
	const dir = repoDir({ 'pnpm-workspace.yaml': present, 'a.Dockerfile': TAG });
	const hold = entryHold('catalog-drift');
	const { applied, held } = syncRepo(dir, IMAGES(), hold);
	expect(applied.map((d) => d.code)).toStrictEqual(['catalog-unused', 'toolchain-pin']);
	expect(held).toStrictEqual([]);
	expect(entryOf(dir)).toBe('');
	expect(readTag(dir)).toBe(NEWER);
	expect(codesOf(dir, hold)).toStrictEqual([['stale-exception', undefined]]);
	expect(syncRepo(dir, IMAGES(), hold).applied).toStrictEqual([]);
});

test.each([
	['catalog-drift', TAG],
	['catalog-unused', TAG],
	['catalog-missing', NEWER],
] as const)(
	'на диске: ссылки нет, но package.json не разобран, rule %s — нужна ли запись, неизвестно',
	(rule, tag) => {
		const dir = repoDir({
			'pnpm-workspace.yaml': present,
			'package.json': '{',
			'a.Dockerfile': TAG,
		});
		syncRepo(dir, IMAGES(), entryHold(rule));
		expect(readTag(dir)).toBe(tag);
		expect(entryOf(dir)).toBe(present);
	},
);

// Ссылка могла стоять в overrides неразобранного файла: без ссылки в package.json подходит любой из трёх кодов.
test.each([
	['ссылки нет', 'catalog-unused', {}, TAG],
	['ссылки нет', 'catalog-drift', {}, TAG],
	['ссылка есть', 'catalog-unused', REFS, NEWER],
] as const)('на диске: workspace не разобран, %s, rule %s', (_, rule, refs, tag) => {
	const dir = repoDir({ ...refs, 'pnpm-workspace.yaml': 'a: [\n', 'a.Dockerfile': TAG });
	syncRepo(dir, IMAGES(), entryHold(rule));
	expect(readTag(dir)).toBe(tag);
});

test.each([
	['catalog-drift', TAG],
	['catalog-missing', NEWER],
] as const)('на диске: запись под ссылкой YAML есть — тег держит её код, rule %s', (rule, tag) => {
	const shared = 'base: &base\n  tool-pkg: 1.60.0\ncatalogs:\n  dev: *base\n';
	const dir = repoDir({ ...REFS, 'pnpm-workspace.yaml': shared, 'a.Dockerfile': TAG });
	syncRepo(dir, IMAGES(), entryHold(rule));
	expect(readTag(dir)).toBe(tag);
	expect(entryOf(dir)).toBe(shared);
});
