// Renovate самого репозитория: свои зависимости, пины тулчейна и те же пины в шаблоне репозитория канона.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

import { describe, expect, test } from 'bun:test';
import JSON5 from 'json5';

import { parsePins } from '../packages/engine/src/canon.ts';
import { PROTO_GUARDRAIL_TOOLS } from '../packages/engine/src/guardrails-port.ts';
import {
	PATHSPEC_VERSION,
	PYYAML_VERSION,
	YAMLLINT_VERSION,
} from '../packages/engine/src/guardrails-yamllint.ts';

const ROOT = join(import.meta.dir, '..');
const AUTOMERGE_PRESET = 'github>alxwlw/canon//renovate/automerge.json5#v1';
const TOOLCHAIN_GROUP = 'toolchain pins';

type Manager = {
	customType?: string;
	managerFilePatterns?: string[];
	matchStrings?: string[];
	depNameTemplate?: string;
	datasourceTemplate?: string;
	packageNameTemplate?: string;
	extractVersionTemplate?: string;
};
type Rule = {
	groupName?: string;
	matchFileNames?: string[];
	matchPackageNames?: string[];
	enabled?: boolean;
	allowedVersions?: string;
	minimumReleaseAgeBehaviour?: string;
};

const own = JSON5.parse(readFileSync(join(ROOT, 'renovate.json5'), 'utf8')) as {
	extends?: string[];
	osvVulnerabilityAlerts?: unknown;
	ignorePaths?: string[];
	ignoreDeps?: string[];
	proto?: { managerFilePatterns?: string[] };
	'github-actions'?: { managerFilePatterns?: string[] };
	customManagers?: Manager[];
	packageRules?: Rule[];
};
const rules = own.packageRules ?? [];
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

// match* внутри правила Renovate склеивает через И, exclude* вычитает: лишнее условие сузило бы правило.
const conditions = (rule: Rule | undefined) =>
	Object.keys(rule ?? {}).filter((k) => /^(match|exclude)/.test(k));

// Паттерн Renovate вида '/regex/' → проверка, что он попадает в существующий файл (ловит переименование).
function hits(pattern: string, file: string): boolean {
	const m = /^\/(.*)\/$/.exec(pattern);
	expect(m).not.toBeNull();
	return new RegExp(m?.[1] ?? '').test(file) && existsSync(join(ROOT, file));
}

const toolchain = () => rules.find((r) => r.groupName === TOOLCHAIN_GROUP);
const grouped = (f: string) =>
	(toolchain()?.matchFileNames ?? []).some((g) => new Bun.Glob(g).match(f));

test('extends: config:recommended и автослияние канона, пресет канона не подключён', () => {
	expect(own.extends).toStrictEqual(['config:recommended', AUTOMERGE_PRESET]);
});

test('уязвимости берутся из OSV', () => {
	expect(own.osvVulnerabilityAlerts).toBe(true);
});

test('ignorePaths: только node_modules', () => {
	expect(own.ignorePaths).toStrictEqual(['**/node_modules/**']);
});

test('свои пакеты и ссылки на себя и на канон выключены одним правилом', () => {
	const off = rules.filter((r) => r.enabled === false);
	expect(off).toHaveLength(1);
	// Точный список: '!имя' в нём отменил бы отключение.
	expect(off[0]?.matchPackageNames).toStrictEqual([
		'@alxwlw/stack-engine',
		'@alxwlw/repo-rules',
		'alxwlw/stack',
		'alxwlw/canon',
	]);
	expect(conditions(off[0])).toStrictEqual(['matchPackageNames']);
});

// Пресеты линта и tsconfig приходят из реестра точной версией: их поднимает бот.
test.each(['@alxwlw/oxlint-config', '@alxwlw/tsconfig'])('%s не выключен', (name) => {
	const disabling = rules.filter(
		(r) =>
			r.enabled === false && (r.matchPackageNames ?? []).some((p) => new Bun.Glob(p).match(name)),
	);
	expect(disabling).toStrictEqual([]);
	expect(own.ignoreDeps).toBeUndefined();
});

test('группа toolchain pins: ровно файлы корня и шаблона, все на месте', () => {
	const files = [
		'.prototools',
		'pnpm-workspace.yaml',
		'package.json',
		'packages/engine/package.json',
		'packages/engine/src/guardrails-yamllint.ts',
		'packages/engine/template/common/_prototools',
		'packages/engine/template/common/package.json',
		'packages/engine/template/common/packages/canon/canon/files/prototools',
	];
	expect(toolchain()?.matchFileNames).toStrictEqual(files);
	for (const f of files) expect(existsSync(join(ROOT, f))).toBe(true);
	expect(conditions(toolchain())).toStrictEqual(['matchFileNames']);
});

// Пины шаблона репозитория канона равны пинам этого репозитория (tests/template.test.ts), поэтому поднимаются с ними
// одной веткой. Файлы с пинами находит обход: новый попадает под проверку сам.
describe('пины шаблона репозитория канона', () => {
	const DIR = 'packages/engine/template';
	const files = readdirSync(join(ROOT, DIR), { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(ROOT, join(e.parentPath, e.name)));
	const withPin = (pin: RegExp) => files.filter((f) => pin.test(read(f))).toSorted();
	const seenBy = (patterns: string[] | undefined, f: string) =>
		(patterns ?? []).some((p) => hits(p, f));

	test('версии инструментов: менеджер proto, группа toolchain pins', () => {
		const found = withPin(/^\w+ = "\d/m);
		expect(found).toHaveLength(2);
		for (const f of found) {
			expect({
				f,
				seen: seenBy(own.proto?.managerFilePatterns, f),
				grouped: grouped(f),
			}).toStrictEqual({ f, seen: true, grouped: true });
		}
	});

	test('packageManager: package.json менеджер npm видит сам, группа toolchain pins', () => {
		const found = withPin(/"packageManager": "\w+@\d/);
		expect(found).toHaveLength(1);
		for (const f of found) {
			expect({ f, name: basename(f), grouped: grouped(f) }).toStrictEqual({
				f,
				name: 'package.json',
				grouped: true,
			});
		}
	});

	// Своя группа у шаблона разнесла бы action на две ветки, и обе были бы красными: тест держит версии равными.
	test('чужие actions: менеджер github-actions, без группы — как .github/workflows', () => {
		const found = withPin(/uses: (?!alxwlw\/stack\/|\.\/)\S+@/);
		expect(found.length).toBeGreaterThan(0);
		for (const f of found) {
			expect({
				f,
				seen: seenBy(own['github-actions']?.managerFilePatterns, f),
				grouped: grouped(f),
			}).toStrictEqual({ f, seen: true, grouped: grouped('.github/workflows/ci.yml') });
		}
	});
});

// Версии инструментов группы guardrails двигают свои customManagers: менеджер proto пропускает инструменты из
// [plugins] (unsupported-datasource). Тексты файлов берутся с диска, ожидаемые значения — из parsePins и константы.
describe('версии инструментов guardrails', () => {
	const managers = (own.customManagers ?? []).filter((c) => c.customType === 'regex');
	// Renovate читает '/regex/' как RE2; именованные группы и классы здесь общие с JS.
	const valuesIn = (c: Manager | undefined, f: string) =>
		(c?.matchStrings ?? [])
			.flatMap((m) => [...read(f).matchAll(new RegExp(m, 'g'))])
			.map((m) => m.groups?.currentValue);
	const covers = (c: Manager | undefined, f: string) =>
		(c?.managerFilePatterns ?? []).some((p) => hits(p, f));
	const only = (name: string) => {
		const found = managers.filter((c) => c.depNameTemplate === name);
		expect(found).toHaveLength(1);
		return found[0];
	};

	test.each(PROTO_GUARDRAIL_TOOLS)(
		'пин %s: одна запись regex, github-releases, пин из .prototools',
		(tool) => {
			const c = only(tool);
			expect(c?.datasourceTemplate).toBe('github-releases');
			const plugin = read(`.moon/proto-plugins/${tool}.toml`);
			const gitUrl = /^git-url\s*=\s*"https:\/\/github\.com\/([^"]+)"/m.exec(plugin)?.[1];
			expect(gitUrl).toBeDefined();
			expect(c?.packageNameTemplate).toBe(gitUrl);
			expect(covers(c, '.prototools')).toBe(true);
			const pin = parsePins(read('.prototools'))[tool];
			expect(pin).toBeDefined();
			// Якоря обязательны: без них версия вырезается из середины чужого тега.
			expect(c?.extractVersionTemplate).toMatch(/^\^v\(\?<version>.+\)\$$/);
			const tag = new RegExp(c?.extractVersionTemplate ?? '(?!)').exec(`v${pin}`);
			expect(tag?.groups?.version).toBe(pin);
			expect(valuesIn(c, '.prototools')).toStrictEqual([pin]);
		},
	);

	test.each([
		['yamllint', YAMLLINT_VERSION],
		['pyyaml', PYYAML_VERSION],
		['pathspec', PATHSPEC_VERSION],
	])('%s: одна запись pypi, константа движка', (name, version) => {
		const c = only(name);
		const file = 'packages/engine/src/guardrails-yamllint.ts';
		expect(c?.datasourceTemplate).toBe('pypi');
		expect(covers(c, file)).toBe(true);
		expect(valuesIn(c, file)).toStrictEqual([version]);
	});
});

test('typescript не поднимается на ночные сборки', () => {
	const rule = rules.find(
		(r) => JSON.stringify(r.matchPackageNames) === JSON.stringify(['typescript']),
	);
	expect(rule?.allowedVersions).toBeDefined();
	// allowedVersions вида '!/regex/': версия, подходящая под regex, отвергается.
	const m = /^!\/(.*)\/$/.exec(rule?.allowedVersions ?? '');
	expect(m).not.toBeNull();
	const night = new RegExp(m?.[1] ?? '');
	expect(night.test('7.1.0-dev.20261104.1')).toBe(true);
	for (const v of ['7.1.0-beta', '7.1.0-rc', '7.1.0', '7.1.1']) expect(night.test(v)).toBe(false);
});

// Мажор Renovate — тег образа ghcr.io/renovatebot/renovate (вход renovate-version). ghcr.io не отдаёт время релиза,
// и при minimumReleaseAge без timestamp-optional обновление навсегда остаётся pending: PR на новый мажор не открыт.
test('мажор Renovate не застревает без времени релиза', () => {
	const image = 'ghcr.io/renovatebot/renovate';
	// Образ — умолчание action: правило нужно, пока renovate.yml задаёт версию этому action.
	expect(read('.github/workflows/renovate.yml')).toMatch(
		/uses: renovatebot\/github-action@\S+\n {8}with:\n(?: {10}.*\n)*? {10}renovate-version: /,
	);
	const idx = rules.findLastIndex((r) => r.matchPackageNames?.includes(image));
	const rule = rules[idx];
	expect(rule?.minimumReleaseAgeBehaviour).toBe('timestamp-optional');
	// Точный список и ни одного другого match*/exclude*: лишнее условие или '!' сузили бы правило.
	expect(rule?.matchPackageNames).toStrictEqual([image]);
	expect(conditions(rule)).toStrictEqual(['matchPackageNames']);
	// Ни одно позднее правило не возвращает обязательное время релиза.
	expect(rules.slice(idx + 1).some((r) => r.minimumReleaseAgeBehaviour !== undefined)).toBe(false);
});

// Переименованный или удалённый файл оставил бы паттерн без цели, и бот молча перестал бы двигать версию.
describe('паттерны файлов называют то, что есть в репозитории', () => {
	const tracked = Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: ROOT })
		.stdout.toString()
		.split('\0')
		.filter((f) => f !== '');
	const patterns = [
		...(own.proto?.managerFilePatterns ?? []),
		...(own['github-actions']?.managerFilePatterns ?? []),
		...(own.customManagers ?? []).flatMap((c) => c.managerFilePatterns ?? []),
	];
	const names = rules.flatMap((r) => r.matchFileNames ?? []);

	test.each(patterns)('managerFilePatterns %s', (pattern) => {
		expect(tracked.filter((f) => hits(pattern, f))).not.toStrictEqual([]);
	});

	test.each(names)('matchFileNames %s', (name) => {
		expect(tracked.filter((f) => new Bun.Glob(name).match(f))).not.toStrictEqual([]);
	});
});
