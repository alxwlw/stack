import * as fs from 'node:fs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { canonFor, knownGroups, readCanonSource } from '@alxwlw/stack-engine/internal/canon.ts';
import { type Profile } from '@alxwlw/stack-engine/internal/config.ts';
import { RENOVATE_CONFIGS } from '@alxwlw/stack-engine/internal/repo.ts';
import { RULE_NAMES, type RuleName } from '@alxwlw/stack-engine/internal/rule-settings.ts';
import { TEST_SETTINGS } from '@alxwlw/stack-engine/internal/testkit-sources.ts';
import { describe, expect, spyOn, test } from 'bun:test';
import { parse as parseJsonc } from 'jsonc-parser';
import { parse as parseYaml } from 'yaml';

import {
	canonBundles,
	canonFile,
	loadCanon,
	matchesAny,
	OWNER_CANON,
	OWNER_SOURCE,
	parseBundles,
} from './testkit-owner.ts';

// Не канон-файл: README лежит рядом с пакетом, а не в canon/.
const README_PATH = join(import.meta.dir, '..', '..', '..', 'README.md');

// Граница с диском: записи манифеста по порядку и содержимое файла.
test('readCanonSource на настоящем canon/: все записи манифеста с содержимым файла', () => {
	const manifest = JSON.parse(readFileSync(join(OWNER_CANON.dir, 'manifest.json'), 'utf8')) as {
		files: { src: string }[];
	};
	const { entries } = readCanonSource(OWNER_CANON);
	expect(entries).toHaveLength(manifest.files.length);
	expect(entries.map((e) => e.src)).toEqual(manifest.files.map((f) => f.src));
	expect(entries.find((e) => e.src === 'files/prototools')?.content).toBe(
		readFileSync(join(OWNER_CANON.dir, 'files', 'prototools'), 'utf8'),
	);
});

// canonFile — вход тестов в канон: файла нет в профиле (или вообще нет) — ошибка с dest и профилем, а не пустая строка.
test('canonFile: файла нет в профиле — ошибка с dest и профилем', () => {
	expect(() => canonFile('.oxfmtrc.jsonc', 'infra')).toThrow(
		'no canon file .oxfmtrc.jsonc for profile infra',
	);
});

test('canonFile: несуществующий dest — ошибка с dest и профилем', () => {
	expect(() => canonFile('.no-such-file.toml')).toThrow(
		'no canon file .no-such-file.toml for profile node',
	);
});

// Поведение правил канона (keywords, allowlist) проверяет сам gitleaks — owner-gitleaks.test.ts.
test('канон gitleaks: первая строка не обещает pre-commit', () => {
	expect(canonFile('.gitleaks.canon.toml').split('\n')[0]).not.toContain('pre-commit');
});

test('канон markdownlint не обещает глоб oxfmt, которого нет', () => {
	const jsonc = canonFile('.markdownlint-cli2.jsonc');
	// Только комментарии: `globs` самого конфига законно содержат **/*.mdx.
	const comments = jsonc
		.split('\n')
		.filter((l) => l.trimStart().startsWith('//'))
		.join('\n');
	expect(comments).not.toContain('mdx');
	expect(comments).not.toContain('existing `.moon/tasks/oxfmt.yml`');
});

test('канон markdownlint: игноры планов и спек superpowers на месте', () => {
	const cfg = parseJsonc(canonFile('.markdownlint-cli2.jsonc')) as { ignores?: string[] };
	expect(cfg.ignores).toEqual(
		expect.arrayContaining(['docs/superpowers/plans/**', 'docs/superpowers/specs/**']),
	);
});

test('канон markdownlint: опция gitignore указывает на .markdownlintignore', () => {
	const cfg = parseJsonc(canonFile('.markdownlint-cli2.jsonc')) as { gitignore?: string };
	expect(cfg.gitignore).toBe('.markdownlintignore');
});

// Шов репо-локальных игноров: cli2 читает .markdownlintignore через опцию gitignore, файл
// засевается один раз (create-if-absent) и дальше принадлежит репо.
test('канон засевает .markdownlintignore как create-if-absent в каждом профиле', () => {
	const source = readCanonSource(OWNER_CANON);
	for (const profile of OWNER_SOURCE.settings.profiles) {
		const entry = canonFor(source, {
			profile,
			with: source.groups.files,
			exceptions: [],
		}).files.find((f) => f.dest === '.markdownlintignore');
		expect(entry?.strategy).toBe('create-if-absent');
	}
});

// Renovate — единственный бот канона: конфиг Dependabot не засевается никому, а группа renovate
// осталась допустимым значением для старых .stack.jsonc и ничего не меняет.
test('canonFor: dependabot.yml не засевается; with renovate не меняет набор файлов', () => {
	const source = readCanonSource(OWNER_CANON);
	for (const profile of OWNER_SOURCE.settings.profiles) {
		const plain = canonFor(source, { profile, with: [], exceptions: [] }).files.map((f) => f.dest);
		expect(plain).not.toContain('.github/dependabot.yml');
		const renovate = canonFor(source, { profile, with: ['renovate'], exceptions: [] }).files.map(
			(f) => f.dest,
		);
		expect(renovate).toEqual(plain);
	}
});

test('канон Renovate: workflow и засев конфига — в каждом профиле', () => {
	const source = readCanonSource(OWNER_CANON);
	for (const profile of OWNER_SOURCE.settings.profiles) {
		const files = canonFor(source, { profile, with: [], exceptions: [] }).files;
		const wf = files.find((f) => f.dest === '.github/workflows/renovate.yml');
		// Файл обязан быть в наборе профиля и быть verbatim (strategy не задан).
		expect(wf).toBeDefined();
		expect(wf?.strategy).toBeUndefined();
		const seed = files.find((f) => f.dest === 'renovate.json5');
		expect(seed?.strategy).toBe('create-if-absent');
		// dest ∪ satisfiedBy = все места, где Renovate ищет конфиг: засев не плодит второй конфиг.
		expect(new Set([seed?.dest, ...(seed?.satisfiedBy ?? [])])).toEqual(new Set(RENOVATE_CONFIGS));
	}
});

// Связка канон-файла workflow с reusable стека проверяется в tests/cross-workflow-calls.test.ts: там разбирается YAML.
test('канон Renovate: засев конфига подключает пресет стека @v1', () => {
	const seed = canonFile('renovate.json5');
	expect(seed).toContain("'github>alxwlw/stack//renovate/canon.json5#v1'");
	expect(seed).toContain("'config:recommended'");
});

test('группа правила peers: известна, попадает в Canon.rules, файлов и каталогов не добавляет', () => {
	const source = readCanonSource(OWNER_CANON);
	expect(knownGroups(source)).toContain('peers');
	for (const profile of OWNER_SOURCE.settings.profiles) {
		const plain = canonFor(source, { profile, with: [], exceptions: [] });
		const peers = canonFor(source, { profile, with: ['peers'], exceptions: [] });
		expect(plain.rules, profile).toStrictEqual([]);
		expect(peers.rules, profile).toStrictEqual(['peers']);
		expect(peers.files, profile).toStrictEqual(plain.files);
		expect(peers.catalogs, profile).toStrictEqual(plain.catalogs);
	}
});

test('группы правил в Canon.rules идут в порядке RULE_GROUPS, каким бы ни был порядок with', () => {
	const cfg = { profile: 'node' as const, with: ['guardrails', 'peers'], exceptions: [] };
	expect(canonFor(readCanonSource(OWNER_CANON), cfg).rules).toStrictEqual(['peers', 'guardrails']);
});

// Строки таблицы «Group» в README: имя группы (текст между обратными кавычками первой ячейки) → вторая ячейка.
function readmeGroupRows(): Map<string, string> {
	const lines = readFileSync(README_PATH, 'utf8').split('\n');
	const start = lines.findIndex((l) => l.startsWith('| Group'));
	const rows = new Map<string, string>();
	for (const line of lines.slice(start + 1)) {
		if (line.trim() === '') break;
		if (!line.startsWith('| `')) continue;
		const cells = line.split('|').map((c) => c.trim());
		const name = /`([^`]+)`/.exec(cells[1] ?? '')?.[1];
		if (name) rows.set(name, cells[2] ?? '');
	}
	return rows;
}

test('README: таблица групп перечисляет ровно группы канона', () => {
	expect([...readmeGroupRows().keys()].sort()).toEqual(knownGroups(readCanonSource(OWNER_CANON)));
});

// «Seeds» в README обещает засев: файл принадлежит репозиторию, sync его не перезаписывает.
test('README: группа «Seeds …» засевает все свои файлы, группа «Syncs …» синхронизирует хотя бы один дословно', () => {
	const manifest = readCanonSource(OWNER_CANON).entries;
	const broken: string[] = [];
	for (const [group, adds] of readmeGroupRows()) {
		const strategies = manifest
			.filter((f) => f.group === group)
			.map((f) => f.strategy ?? 'verbatim');
		if (
			adds.startsWith('Seeds') &&
			!(strategies.length > 0 && strategies.every((s) => s === 'create-if-absent'))
		)
			broken.push(group);
		if (adds.startsWith('Syncs') && !strategies.includes('verbatim')) broken.push(group);
	}
	expect(broken).toEqual([]);
});

const MOON_TASKS = ['typescript', 'oxlint', 'oxfmt', 'bun-test'];

test('moon-tasks: четыре файла задач синхронизируются дословно, stack.yml — засев', () => {
	const group = readCanonSource(OWNER_CANON).entries.filter((f) => f.group === 'moon-tasks');
	for (const name of MOON_TASKS) {
		const entry = group.find((f) => f.dest === `.moon/tasks/${name}.yml`);
		expect(entry?.strategy ?? 'verbatim').toBe('verbatim');
		expect(entry?.appliesTo).toEqual(['node', 'contracts']);
	}
	// stack.yml — два входа манифеста с одним dest (команда у infra своя): засев оба, вместе — все профили.
	const seeds = group.filter((f) => f.dest === '.moon/tasks/stack.yml');
	expect(seeds.map((f) => f.strategy)).toEqual(['create-if-absent', 'create-if-absent']);
	expect(seeds.flatMap((f) => f.appliesTo).sort()).toEqual(['contracts', 'infra', 'node']);
});

test('moon-tasks: форма потребителей — Bun, tsc --noEmit от корня, lint с отчётом о лишних disable', () => {
	const read = (name: string): string => canonFile(`.moon/tasks/${name}.yml`);
	expect(read('typescript')).toContain(
		`'"$MOON_WORKSPACE_ROOT/node_modules/typescript/bin/tsc"', '--noEmit'`,
	);
	expect(read('typescript')).toMatch(/^\s+shell: true$/mu);
	expect(read('oxlint')).toContain("'--type-aware'");
	expect(read('oxlint')).toContain("'--report-unused-disable-directives'");
	expect(read('oxlint')).not.toContain('lint-fix');
	expect(read('oxfmt')).toContain("'oxfmt', '--check', '.'");
	expect(read('bun-test')).toContain("args: ['test']");
	for (const name of MOON_TASKS) {
		expect(read(name)).toContain('sync-managed');
		expect(read(name)).not.toContain('create-if-absent');
		expect(read(name)).not.toMatch(/\$(?:workspaceRoot|projectRoot)\b/u);
	}
});

// Входы задач: всё, что задача читает (lock, пины тулчейна, манифесты, конфиги), иначе moon отдаёт
// кеш после правки этого. Необязательные файлы — фигурные глобы: перечисленный файл, которого нет,
// moon помечает WARN на каждой задаче, а глоб без совпадений молчит.
const TASK_INPUTS: Record<string, { task: string; inputs: string[] }> = {
	'bun-test': {
		task: 'test',
		inputs: [
			'/pnpm-lock.yaml',
			'/{.prototools,package.json}',
			'{tsconfig.json,package.json,bunfig.toml}',
		],
	},
	oxlint: {
		task: 'lint',
		inputs: [
			'@group(tests)',
			'/pnpm-lock.yaml',
			'/{.oxlintrc.json,.oxlintrc.jsonc,oxlint.config.{ts,mts}}',
			'/{.prototools,.gitignore,package.json}',
			'{.gitignore,package.json,bunfig.toml,.oxlintrc.json,.oxlintrc.jsonc,oxlint.config.{ts,mts}}',
		],
	},
	oxfmt: {
		task: 'format',
		inputs: ['**/*', '/pnpm-lock.yaml', '/{.prototools,.editorconfig,.gitignore}'],
	},
	typescript: {
		task: 'typecheck',
		inputs: ['/pnpm-lock.yaml', '/{.prototools,package.json}', '{package.json,bunfig.toml}'],
	},
};

test('moon-tasks: задачи хешируют lock, .prototools и манифесты', () => {
	for (const [name, { task, inputs }] of Object.entries(TASK_INPUTS)) {
		const doc = parseYaml(canonFile(`.moon/tasks/${name}.yml`)) as {
			tasks: Record<string, { inputs: string[] }>;
		};
		expect([name, doc.tasks[task]?.inputs]).toEqual([name, expect.arrayContaining(inputs)]);
	}
});

// Задачу из .moon/tasks/ наследует каждый проект воркспейса, а .stack.jsonc лежит в корне: засев
// запускает stack check из корня, входы — от корня. Команда — как в check.yml: pnpm exec в
// pnpm-воркспейсе, bunx у infra (там нет package.json и node_modules).
const STACK_CHECK: Record<Profile, { command: string; inputs: string[] }> = {
	node: {
		command: 'pnpm exec stack check',
		inputs: ['/.stack.jsonc', '/.prototools', '/pnpm-workspace.yaml'],
	},
	contracts: {
		command: 'pnpm exec stack check',
		inputs: ['/.stack.jsonc', '/.prototools', '/pnpm-workspace.yaml'],
	},
	infra: { command: 'bunx @alxwlw/stack check', inputs: ['/.stack.jsonc', '/.prototools'] },
};

test('moon-tasks: stack.yml запускается из корня воркспейса', () => {
	for (const profile of OWNER_SOURCE.settings.profiles) {
		const content = canonFile('.moon/tasks/stack.yml', profile);
		const task = (parseYaml(content) as { tasks: Record<string, Record<string, unknown>> }).tasks[
			'stack-check'
		];
		expect([profile, task?.command, task?.inputs]).toEqual([
			profile,
			STACK_CHECK[profile]?.command,
			STACK_CHECK[profile]?.inputs,
		]);
		expect([profile, task?.options]).toEqual([
			profile,
			{ cache: false, runFromWorkspaceRoot: true },
		]);
		expect(content).toContain('(seeded once via --with=moon-tasks; repo-owned afterwards)');
	}
});

test('readCanonSource читает manifest.json и catalogs.json по одному разу', () => {
	const spy = spyOn(fs, 'readFileSync');
	try {
		loadCanon({ profile: 'node', with: ['libs', 'knip'], exceptions: [] });
		const paths = spy.mock.calls.map((c) => String(c[0]));
		expect(paths.filter((p) => p.endsWith('manifest.json'))).toHaveLength(1);
		expect(paths.filter((p) => p.endsWith('catalogs.json'))).toHaveLength(1);
	} finally {
		spy.mockRestore();
	}
});

const okBundle = { match: ['@x/**'], required: ['@x/a'], sameVersion: [['@x/**']] };

// JSON.stringify не пишет собственный ключ __proto__ из литерала, поэтому текст файла задан строкой.
test('parseBundles отклоняет: запись с именем __proto__', () => {
	const text = '{"__proto__":{"match":["@x/**"],"required":["@x/a"],"sameVersion":[["@x/**"]]}}';
	expect(() => parseBundles(text, 'b.json')).toThrow('b.json: __proto__: ');
});

test('parseBundles: правильная запись читается как есть', () => {
	expect(parseBundles(JSON.stringify({ x: okBundle }), 'b.json')).toStrictEqual({ x: okBundle });
});

// [что сломано, содержимое файла, что обязано быть в сообщении, запись в сообщении]
const badBundles: [string, unknown, string, boolean][] = [
	['верх — массив', [okBundle], 'b.json', false],
	['ни одной записи', {}, 'b.json', false],
	['лишний ключ', { x: { ...okBundle, sameversion: [] } }, 'sameversion', true],
	['нет ключа', { x: { match: ['@x/**'], required: ['@x/a'] } }, 'sameVersion', true],
	['пустой match', { x: { ...okBundle, match: [] } }, 'match', true],
	['пустая группа sameVersion', { x: { ...okBundle, sameVersion: [[]] } }, 'sameVersion', true],
	['не строка в required', { x: { ...okBundle, required: [5] } }, 'required', true],
	['отрицание в match', { x: { ...okBundle, match: ['!@x/b'] } }, '!@x/b', true],
	['regex в sameVersion', { x: { ...okBundle, sameVersion: [['/^@x\\//']] } }, '/^@x\\//', true],
	['glob в required', { x: { ...okBundle, required: ['@x/*'] } }, '@x/*', true],
];

test.each(badBundles)('parseBundles отклоняет: %s', (_what, data, needle, hasEntry) => {
	const parse = () => parseBundles(JSON.stringify(data), 'b.json');
	expect(parse).toThrow(needle);
	expect(parse).toThrow('b.json: ');
	if (hasEntry) expect(parse).toThrow('b.json: x');
});

// Связки: пакеты, которые пинят друг друга точно и поднимаются одной веткой Renovate (Bundle в GLOSSARY).
// Состав выводится из каталога по шаблону: новая запись под шаблон связки проверяется без правки данных и тестов.
const bundles = canonBundles();

const catalogs = readCanonSource(OWNER_CANON).catalogs;

const bundleNames = Object.keys(bundles);

describe('связки canon/bundles.json в каталогах канона', () => {
	test.each(bundleNames)(
		'%s: required под match и целиком в каждом каталоге с пакетом связки',
		(name) => {
			const b = bundles[name]!;
			expect(b.required.filter((n) => !matchesAny(b.match, n))).toStrictEqual([]);
			const holders = Object.entries(catalogs).filter(([, entries]) =>
				Object.keys(entries).some((k) => matchesAny(b.match, k)),
			);
			expect(holders.length).toBeGreaterThan(0);
			for (const [catalog, entries] of holders) {
				expect([catalog, b.required.filter((n) => !Object.hasOwn(entries, n))]).toStrictEqual([
					catalog,
					[],
				]);
			}
		},
	);

	test.each(bundleNames)('%s: в каждой группе sameVersion одна версия', (name) => {
		const b = bundles[name]!;
		for (const g of b.sameVersion) {
			for (const p of g) {
				const found = Object.values(catalogs).some((entries) =>
					Object.keys(entries).some((k) => matchesAny([p], k)),
				);
				expect([p, found]).toStrictEqual([p, true]);
			}
			for (const [catalog, entries] of Object.entries(catalogs)) {
				const names = Object.keys(entries).filter((k) => matchesAny(g, k));
				expect([catalog, names.filter((n) => !matchesAny(b.match, n))]).toStrictEqual([
					catalog,
					[],
				]);
				const listing = names.map((n) => `${n}@${entries[n]}`);
				const many = new Set(names.map((n) => entries[n])).size > 1;
				expect([catalog, g, many ? listing : []]).toStrictEqual([catalog, g, []]);
			}
		}
	});

	test('пакет каталога — не больше чем в одной связке и одной группе версий своей связки', () => {
		const bad: [string, string, string[]][] = [];
		for (const [catalog, entries] of Object.entries(catalogs)) {
			for (const n of Object.keys(entries)) {
				const hit = bundleNames.filter((k) => matchesAny(bundles[k]!.match, n));
				if (hit.length > 1) bad.push([catalog, n, hit]);
				for (const k of hit) {
					const groups = bundles[k]!.sameVersion.filter((g) => matchesAny(g, n));
					if (groups.length > 1) bad.push([catalog, n, groups.map((g) => g.join(' '))]);
				}
			}
		}
		expect(bad).toStrictEqual([]);
	});
});

// Правило приходит в движок раньше, чем канон владельца его включает: включение — отдельная правка после замера.
const OFF_IN_OWNER_CANON: readonly RuleName[] = [];

test('канон владельца включает все правила, пресет Renovate — с тегом мажора', () => {
	const { rules } = OWNER_SOURCE.settings;
	expect(Object.keys(rules).sort()).toStrictEqual(
		RULE_NAMES.filter((n) => !OFF_IN_OWNER_CANON.includes(n)).sort(),
	);
	// Без тега или с #main потребитель получал бы неопубликованный канон, а пресет — тот же источник,
	// что и rollout (плавающий v1).
	expect(rules['renovate-preset']?.preset).toMatch(/#v\d+$/);
});

// Тексты правил живут в двух местах — в settings.json и в литерале тестов; без этого теста тесты на
// testCanon прошли бы на тексте, которого у канона владельца уже нет. Имена тестового канона — по таблице замен
// (scope @alxwlw/ → @test/, пресет github>alxwlw/ → github>test/): их заменой и сверяются тексты.
//
// Версию пина action-input-pin зеркало не сверяет: её двигает бот Renovate (renovate.json5) в одном файле,
// settings.json, и сверка по тексту краснила бы каждый его PR, пока кто-то не поправит testkit руками.
// Всё остальное в пине (tool, action, input, prefix) сверяется как раньше.
test('TEST_SETTINGS — зеркало канона владельца: правила, группы, устаревшие группы', () => {
	const mirror = (s: typeof TEST_SETTINGS) =>
		JSON.stringify({
			rules: {
				...s.rules,
				'action-input-pin': s.rules['action-input-pin'] && {
					...s.rules['action-input-pin'],
					pins: s.rules['action-input-pin'].pins.map(({ version: _version, ...pin }) => pin),
				},
			},
			groups: s.groups,
			deprecatedGroups: s.deprecatedGroups,
		});
	expect(mirror(TEST_SETTINGS)).toBe(
		mirror(OWNER_SOURCE.settings)
			.replaceAll('@alxwlw/', '@test/')
			.replaceAll('github>alxwlw/', 'github>test/'),
	);
});
