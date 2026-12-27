import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

import { parsePins } from '@alxwlw/stack-engine/internal/canon.ts';
import { PROTO_GUARDRAIL_TOOLS } from '@alxwlw/stack-engine/internal/guardrails-port.ts';
import {
	PATHSPEC_VERSION,
	PYYAML_VERSION,
	YAMLLINT_VERSION,
} from '@alxwlw/stack-engine/internal/guardrails-yamllint.ts';
import { describe, expect, test } from 'bun:test';
import JSON5 from 'json5';

import { canonBundles } from './testkit-owner.ts';

const ROOT = join(import.meta.dir, '..', '..', '..');
const AUTOMERGE_PRESET = 'github>alxwlw/stack//renovate/automerge.json5#v1';

// Renovate самого стека двигает пины канона. Пресет канона он подключать не должен: тот выключает
// proto и каталог dev — ровно то, что здесь нужно поднимать.
const ownRenovate = JSON5.parse(readFileSync(join(ROOT, 'renovate.json5'), 'utf8')) as {
	extends?: string[];
	osvVulnerabilityAlerts?: unknown;
	proto?: { managerFilePatterns?: string[] };
	'github-actions'?: { managerFilePatterns?: string[] };
	customManagers?: {
		customType?: string;
		managerFilePatterns?: string[];
		matchStrings?: string[];
		depNameTemplate?: string;
		datasourceTemplate?: string;
		packageNameTemplate?: string;
		extractVersionTemplate?: string;
	}[];
	ignorePaths?: string[];
	packageRules?: {
		groupName?: string;
		separateMajorMinor?: boolean;
		matchFileNames?: string[];
		matchPackageNames?: string[];
		enabled?: boolean;
		allowedVersions?: string;
		automerge?: boolean;
		minimumReleaseAgeBehaviour?: string;
	}[];
};

// Паттерн Renovate вида '/regex/' → проверка, что он попадает в существующий файл (ловит переименование).
function hits(pattern: string, file: string): boolean {
	const m = /^\/(.*)\/$/.exec(pattern);
	expect(m).not.toBeNull();
	return new RegExp(m?.[1] ?? '').test(file) && existsSync(join(ROOT, file));
}

test('свой renovate.json5: без пресета канона', () => {
	// Пресет канона — любая ссылка на репо стека в extends, кроме пресета automerge (он подключён, как у потребителей).
	expect(
		(ownRenovate.extends ?? []).some((e) => e.includes('alxwlw/stack') && e !== AUTOMERGE_PRESET),
	).toBe(false);
});

// Пресет канона выключает у потребителя каталоги канона, и исправления уязвимостей в них бот там не предлагает:
// закреплённую каноном версию двигает только этот репо. Опцию даёт пресет канона, а здесь он не подключён.
test('свой renovate.json5: уязвимости берутся из OSV', () => {
	expect(ownRenovate.osvVulnerabilityAlerts).toBe(true);
});

test('свой renovate.json5: свои пакеты и ссылки на стек выключены одним правилом', () => {
	const rule = (ownRenovate.packageRules ?? []).find(
		(r) =>
			r.enabled === false &&
			(r.matchPackageNames ?? []).includes('@alxwlw/**') &&
			(r.matchPackageNames ?? []).includes('alxwlw/stack'),
	);
	expect(rule).toBeDefined();
	// Точный список: '!alxwlw/stack' в нём отменил бы отключение для ссылок на стек, а includes это пропустит.
	expect(rule?.matchPackageNames).toEqual(['@alxwlw/**', 'alxwlw/stack']);
	// match* внутри правила Renovate склеивает через И, exclude* вычитает: лишний matchManagers или
	// excludePackageNames сузил бы правило, и ссылки alxwlw/stack@v1 в github-actions остались бы включёнными.
	expect(Object.keys(rule ?? {}).filter((k) => /^(match|exclude)/.test(k))).toEqual([
		'matchPackageNames',
	]);
});

test('свой renovate.json5: proto видит канон-prototools, jsonata — catalogs.json', () => {
	expect(
		(ownRenovate.proto?.managerFilePatterns ?? []).some((p) =>
			hits(p, 'packages/stack/canon/files/prototools'),
		),
	).toBe(true);
	const jsonata = (ownRenovate.customManagers ?? []).find((c) => c.customType === 'jsonata');
	expect(
		(jsonata?.managerFilePatterns ?? []).some((p) => hits(p, 'packages/stack/canon/catalogs.json')),
	).toBe(true);
});

test('свой renovate.json5: канон и корень — одна группа canon pins', () => {
	const group = (ownRenovate.packageRules ?? []).find((r) => r.groupName === 'canon pins');
	for (const f of [
		'packages/stack/canon/files/prototools',
		'packages/stack/canon/catalogs.json',
		'.prototools',
		'pnpm-workspace.yaml',
		'package.json',
		'packages/stack/package.json',
		'packages/engine/package.json',
		'packages/engine/src/guardrails-yamllint.ts',
		'packages/engine/template/common/_prototools',
		'packages/engine/template/common/package.json',
		'packages/engine/template/common/packages/canon/canon/files/prototools',
	]) {
		expect(existsSync(join(ROOT, f))).toBe(true);
		expect((group?.matchFileNames ?? []).some((g) => new Bun.Glob(g).match(f))).toBe(true);
	}
	// Лишний match*/exclude* сузил бы группу: часть файлов ушла бы из canon pins в отдельные PR.
	expect(Object.keys(group ?? {}).filter((k) => /^(match|exclude)/.test(k))).toEqual([
		'matchFileNames',
	]);
});

// Пины шаблона репозитория канона равны пинам этого репозитория (tests/template.test.ts), поэтому поднимаются с ними
// одной веткой. Файлы с пинами находит обход: новый попадает под проверку сам.
describe('renovate.json5: пины шаблона репозитория канона', () => {
	const DIR = 'packages/engine/template';
	const files = readdirSync(join(ROOT, DIR), { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(ROOT, join(e.parentPath, e.name)));
	const withPin = (pin: RegExp) =>
		files.filter((f) => pin.test(readFileSync(join(ROOT, f), 'utf8'))).toSorted();
	const group = (ownRenovate.packageRules ?? []).find((r) => r.groupName === 'canon pins');
	const grouped = (f: string) =>
		(group?.matchFileNames ?? []).some((g) => new Bun.Glob(g).match(f));
	const seenBy = (patterns: string[] | undefined, f: string) =>
		(patterns ?? []).some((p) => hits(p, f));

	test('версии инструментов: менеджер proto, группа canon pins', () => {
		const found = withPin(/^\w+ = "\d/m);
		expect(found).toHaveLength(2);
		for (const f of found) {
			expect({
				f,
				seen: seenBy(ownRenovate.proto?.managerFilePatterns, f),
				grouped: grouped(f),
			}).toStrictEqual({ f, seen: true, grouped: true });
		}
	});

	test('packageManager: package.json менеджер npm видит сам, группа canon pins', () => {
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
				seen: seenBy(ownRenovate['github-actions']?.managerFilePatterns, f),
				grouped: grouped(f),
			}).toStrictEqual({ f, seen: true, grouped: grouped('.github/workflows/ci.yml') });
		}
	});
});

// Связка из canon/bundles.json бампается одной веткой: своё правило 'bundle <имя>' с тем же matchPackageNames.
// Правило стоит ниже canon pins: Renovate применяет совпавшие правила по порядку, поздний groupName перекрывает ранний.
describe('renovate.json5: правила связок canon/bundles.json', () => {
	const bundles = canonBundles();
	const rules = ownRenovate.packageRules ?? [];
	const canonIdx = rules.findIndex((r) => r.groupName === 'canon pins');

	test.each(Object.keys(bundles))(
		'bundle %s: одно правило, тот же matchPackageNames, ниже canon pins',
		(name) => {
			expect(canonIdx).toBeGreaterThanOrEqual(0);
			const idx = rules.flatMap((r, i) => (r.groupName === `bundle ${name}` ? [i] : []));
			// Своя группа, ни с кем не общая: общая слила бы мажор одной связки с другой.
			expect(idx).toHaveLength(1);
			const rule = rules[idx[0] ?? -1];
			expect(rule?.matchPackageNames).toStrictEqual(bundles[name]?.match);
			// Лишний match*/exclude* сузил бы правило: часть пакетов связки ушла бы из ветки.
			expect(Object.keys(rule ?? {}).filter((k) => /^(match|exclude)/.test(k))).toStrictEqual([
				'matchPackageNames',
			]);
			expect(rule?.separateMajorMinor).toBe(false);
			expect(idx[0]).toBeGreaterThan(canonIdx);
		},
	);

	test('правило группы по именам пакетов — правило связки из canon/bundles.json', () => {
		// Правило с groupName и matchPackageNames группирует пакеты в одну ветку — это связка, и её запись обязана быть.
		const orphans = rules
			.filter((r) => r.groupName !== undefined && r.matchPackageNames !== undefined)
			.map((r) => r.groupName)
			.filter((g) => !Object.keys(bundles).some((n) => g === `bundle ${n}`));
		expect(orphans).toStrictEqual([]);
	});
});

test('свой renovate.json5: фикстуры Renovate не трогает', () => {
	expect(ownRenovate.ignorePaths ?? []).toContain('fixtures/**');
	// ignorePaths заменяет, а не дополняет config:recommended — node_modules надо вернуть явно.
	expect(ownRenovate.ignorePaths ?? []).toContain('**/node_modules/**');
});

test('renovate.json5: typescript не поднимается на ночные сборки', () => {
	const rule = (ownRenovate.packageRules ?? []).find(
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

// Версии инструментов группы guardrails двигают свои customManagers: менеджер proto пропускает инструменты из
// [plugins] (unsupported-datasource). Тексты файлов берутся с диска, ожидаемые значения — из parsePins и константы.
describe('renovate.json5: версии инструментов guardrails', () => {
	const managers = (ownRenovate.customManagers ?? []).filter((c) => c.customType === 'regex');
	const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
	const prototoolsFiles = ['packages/stack/canon/files/prototools', '.prototools'];
	// Renovate читает '/regex/' как RE2; именованные группы и классы здесь общие с JS.
	const toRegExp = (s: string) => new RegExp(s, 'g');
	const covers = (c: { managerFilePatterns?: string[] }, f: string) =>
		(c.managerFilePatterns ?? []).some((p) => hits(p, f));

	test.each(PROTO_GUARDRAIL_TOOLS)(
		'пин %s: одна запись regex, github-releases, пин из текста файла',
		(tool) => {
			const found = managers.filter((c) => c.depNameTemplate === tool);
			expect(found).toHaveLength(1);
			const c = found[0];
			expect(c?.datasourceTemplate).toBe('github-releases');
			const plugin = read(`packages/stack/canon/files/proto-plugins/${tool}.toml`);
			const gitUrl = /^git-url\s*=\s*"https:\/\/github\.com\/([^"]+)"/m.exec(plugin)?.[1];
			expect(gitUrl).toBeDefined();
			expect(c?.packageNameTemplate).toBe(gitUrl);
			const ex = /^\^v\(\?<version>(.+)\)\$$/.exec(c?.extractVersionTemplate ?? '');
			expect(ex).not.toBeNull();
			for (const f of prototoolsFiles) {
				expect(covers(c ?? {}, f)).toBe(true);
				const pin = parsePins(read(f))[tool];
				expect(pin).toBeDefined();
				expect(new RegExp(c?.extractVersionTemplate ?? '').exec(`v${pin}`)?.groups?.version).toBe(
					pin,
				);
				const matches = (c?.matchStrings ?? []).flatMap((m) => [...read(f).matchAll(toRegExp(m))]);
				expect(matches.map((m) => m.groups?.currentValue)).toStrictEqual([pin]);
			}
		},
	);

	test('yamllint: одна запись pypi, константа из файла', () => {
		const found = managers.filter((c) => c.depNameTemplate === 'yamllint');
		expect(found).toHaveLength(1);
		const c = found[0];
		const file = 'packages/engine/src/guardrails-yamllint.ts';
		expect(c?.datasourceTemplate).toBe('pypi');
		expect(covers(c ?? {}, file)).toBe(true);
		const matches = (c?.matchStrings ?? []).flatMap((m) => [...read(file).matchAll(toRegExp(m))]);
		expect(matches.map((m) => m.groups?.currentValue)).toStrictEqual([YAMLLINT_VERSION]);
	});

	test.each([
		['pyyaml', PYYAML_VERSION],
		['pathspec', PATHSPEC_VERSION],
	])('%s: одна запись pypi, константа из файла', (name, version) => {
		const found = managers.filter((c) => c.depNameTemplate === name);
		expect(found).toHaveLength(1);
		const c = found[0];
		const file = 'packages/engine/src/guardrails-yamllint.ts';
		expect(c?.datasourceTemplate).toBe('pypi');
		expect(covers(c ?? {}, file)).toBe(true);
		const matches = (c?.matchStrings ?? []).flatMap((m) => [...read(file).matchAll(toRegExp(m))]);
		expect(matches.map((m) => m.groups?.currentValue)).toStrictEqual([version]);
	});
});

// Версию foundry у потребителей бот ведёт сам (вход version действия), а в настройках канона её ведёт этот репо:
// regex-менеджер читает блок pin правила action-input-pin; тест читает настоящий файл настроек, а прочие образцы
// строит сам.
describe('renovate.json5: версия foundry в настройках канона', () => {
	const SETTINGS = 'packages/stack/canon/settings.json';
	const FOUNDRY_ACTION = 'foundry-rs/foundry-toolchain';
	const found = (ownRenovate.customManagers ?? []).filter((c) => c.depNameTemplate === 'foundry');
	const manager = found[0];
	const toRegExp = (s: string) => new RegExp(s, 'g');
	const covers = (c: { managerFilePatterns?: string[] }, f: string) =>
		(c.managerFilePatterns ?? []).some((p) => hits(p, f));
	const valuesIn = (text: string) =>
		(manager?.matchStrings ?? []).flatMap((m) =>
			[...text.matchAll(toRegExp(m))].map((x) => x.groups?.currentValue),
		);
	const foundryPin = (version: string) => ({
		tool: 'foundry',
		action: FOUNDRY_ACTION,
		input: 'version',
		prefix: 'v',
		version,
	});
	const otherPin = (version: string) => ({
		tool: 'other',
		action: 'owner/setup-tool',
		input: 'version',
		prefix: 'v',
		version,
	});
	const settingsText = readFileSync(join(ROOT, SETTINGS), 'utf8');
	const settings = JSON.parse(settingsText) as {
		rules: Record<string, { pins?: { action: string; version: string }[] } | undefined>;
	};
	const realPin = settings.rules['action-input-pin']?.pins?.find(
		(p) => p.action === FOUNDRY_ACTION,
	);
	const withRule = (pins: object[], indent: string | undefined) =>
		JSON.stringify(
			{ ...settings, rules: { ...settings.rules, 'action-input-pin': { pins } } },
			null,
			indent,
		);

	test('одна запись regex: github-releases, пакет foundry-rs/foundry, покрывает настройки канона', () => {
		expect(found).toHaveLength(1);
		expect(manager?.customType).toBe('regex');
		expect(manager?.datasourceTemplate).toBe('github-releases');
		expect(manager?.packageNameTemplate).toBe('foundry-rs/foundry');
		expect(covers(manager ?? {}, SETTINGS)).toBe(true);
	});

	test('версия находится в настоящих настройках канона', () => {
		expect(realPin?.version).toMatch(/^\d+\.\d+\.\d+$/);
		expect(valuesIn(settingsText)).toStrictEqual([realPin?.version]);
	});

	test('образец в одну строку между двумя другими pin: найдена только версия foundry', () => {
		const text = withRule([otherPin('9.9.9'), foundryPin('1.10.1'), otherPin('8.8.8')], undefined);
		expect(valuesIn(text)).toStrictEqual(['1.10.1']);
	});

	test('образец с pin другого action: версия foundry не находится', () => {
		expect(valuesIn(withRule([otherPin('9.9.9')], '\t'))).toStrictEqual([]);
	});

	// `[^{}]*` держит поиск внутри одного объекта pin: версия соседнего pin не должна достаться foundry.
	test('pin foundry с version до action и соседним pin: версия соседа не находится', () => {
		const first = { tool: 'foundry', version: '1.10.1', action: FOUNDRY_ACTION, input: 'version' };
		expect(valuesIn(withRule([first, otherPin('9.9.9')], '\t'))).toStrictEqual([]);
		expect(valuesIn(withRule([first, otherPin('9.9.9')], undefined))).toStrictEqual([]);
	});

	test('pin foundry без version и соседним pin: версия соседа не находится', () => {
		const first = { tool: 'foundry', action: FOUNDRY_ACTION, input: 'version' };
		expect(valuesIn(withRule([first, otherPin('9.9.9')], '\t'))).toStrictEqual([]);
		expect(valuesIn(withRule([first, otherPin('9.9.9')], undefined))).toStrictEqual([]);
	});

	test('pin foundry с version nightly: не находится', () => {
		expect(valuesIn(withRule([{ ...foundryPin('nightly') }], '\t'))).toStrictEqual([]);
	});

	test.each(['v1.10.1'])('extractVersionTemplate: %s даёт 1.10.1', (tag) => {
		const re = new RegExp(manager?.extractVersionTemplate ?? '(?!)');
		expect(re.exec(tag)?.groups?.version).toBe('1.10.1');
	});

	test.each(['nightly-2cebb37', 'nightly', 'stable', 'v1.11.0-rc1', '1.10.1'])(
		'extractVersionTemplate: %s не совпадает',
		(tag) => {
			expect(new RegExp(manager?.extractVersionTemplate ?? '(?!)').test(tag)).toBe(false);
		},
	);

	test('автослияние foundry выключено последним правилом, настройки канона вне группы canon pins', () => {
		const rules = ownRenovate.packageRules ?? [];
		const idx = rules.findLastIndex((r) =>
			(r.matchPackageNames ?? []).includes('foundry-rs/foundry'),
		);
		expect(idx).toBeGreaterThanOrEqual(0);
		expect(rules[idx]?.automerge).toBe(false);
		// Ни одно позднее правило не возвращает автослияние.
		expect(rules.slice(idx + 1).some((r) => r.automerge === true)).toBe(false);
		const group = rules.find((r) => r.groupName === 'canon pins');
		expect(group).toBeDefined();
		expect(
			(group?.matchFileNames ?? []).some((g) => g === SETTINGS || new Bun.Glob(g).match(SETTINGS)),
		).toBe(false);
	});
});

// Мажор Renovate — тег образа ghcr.io/renovatebot/renovate (вход renovate-version). ghcr.io не отдаёт время релиза,
// и при minimumReleaseAge без timestamp-optional обновление навсегда остаётся pending: PR на новый мажор не открыт.
test('renovate.json5: мажор Renovate не застревает без времени релиза', () => {
	const image = 'ghcr.io/renovatebot/renovate';
	// Образ — умолчание action: правило нужно, пока renovate.yml задаёт версию этому action.
	expect(readFileSync(join(ROOT, '.github/workflows/renovate.yml'), 'utf8')).toMatch(
		/uses: renovatebot\/github-action@\S+\n {8}with:\n(?: {10}.*\n)*? {10}renovate-version: /,
	);
	const rules = ownRenovate.packageRules ?? [];
	const idx = rules.findLastIndex((r) => r.matchPackageNames?.includes(image));
	const rule = rules[idx];
	expect(rule?.minimumReleaseAgeBehaviour).toBe('timestamp-optional');
	// Точный список и ни одного другого match*/exclude*: лишнее условие или '!' сузили бы правило.
	expect(rule?.matchPackageNames).toStrictEqual([image]);
	expect(Object.keys(rule ?? {}).filter((k) => /^(match|exclude)/.test(k))).toStrictEqual([
		'matchPackageNames',
	]);
	// Ни одно позднее правило не возвращает обязательное время релиза.
	expect(rules.slice(idx + 1).some((r) => r.minimumReleaseAgeBehaviour !== undefined)).toBe(false);
});
