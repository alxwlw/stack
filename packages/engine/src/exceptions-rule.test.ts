import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { checkRepo, syncRepo } from './check.ts';
import { type Exception, holdsItem, resolve, SUPPRESSIBLE } from './exceptions.ts';
import type { Finding } from './findings.ts';
import { repoDir, testCanon } from './testkit.ts';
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

test('holdsItem: суженное до другого правила файл и запись не держит', () => {
	const file = { file: '.prototools' };
	const entry = { catalog: 'dev', name: 'vitest' };
	const pm: Exception = { file: '.prototools', rule: 'package-manager', reason: 'r' };
	expect(holdsItem([pm], file)).toBe(false);
	expect(holdsItem([{ ...pm, rule: 'file-drift' }], file)).toBe(true);
	expect(holdsItem([{ ...pm, rule: 'file-missing' }], file)).toBe(true);
	expect(holdsItem([{ file: '.prototools', reason: 'r' }], file)).toBe(true);
	const age: Exception = {
		catalog: 'dev',
		name: 'vitest',
		rule: 'release-age-exclude',
		reason: 'r',
	};
	expect(holdsItem([age], entry)).toBe(false);
	expect(holdsItem([{ ...age, rule: 'catalog-drift' }], entry)).toBe(true);
	expect(holdsItem([{ ...age, rule: 'catalog-missing' }], entry)).toBe(true);
	expect(holdsItem([{ ...age, rule: undefined }], entry)).toBe(true);
	expect(holdsItem([{ ...age, name: 'other', rule: undefined }], entry)).toBe(false);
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
