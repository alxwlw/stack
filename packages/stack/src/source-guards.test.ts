import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { OWNER_SOURCE } from './testkit-owner.ts';

// Код функции команды и боевых портов получает окружение, cwd и argv параметрами: прочитанное из процесса
// делает тест в процессе зависимым от места запуска (в GitHub Actions GITHUB_ACTIONS=true меняет группы).
const NO_PROCESS = [
	'command.ts',
	'output.ts',
	'peers-port.ts',
	'repo-rules-port.ts',
	'sync-pr-port.ts',
	'guardrails-port.ts',
	'cli.ts',
	'canon-package.ts',
];

// Любое упоминание процесса: окружение, argv и выход, в том числе через Bun.env и деструктуризацию.
const PROCESS_READ = /\bprocess\b|Bun\.(?:env|argv)/;

test.each(NO_PROCESS)('%s не читает процесс: ни окружения, ни cwd, ни argv, ни выхода', (file) => {
	const text = readFileSync(join(import.meta.dir, file), 'utf8');
	expect(text.match(new RegExp(PROCESS_READ, 'g')) ?? []).toStrictEqual([]);
});

test.each([
	'const t = Bun.env.GH_TOKEN;',
	'const { env, argv } = process;',
	'const a = process.argv[2];',
	'const e = process.env;',
	'process.exit(1);',
	'const d = process.cwd();',
	'const v = Bun.argv;',
])('регулярка сторожа ловит нарушение: %s', (line) => {
	expect(PROCESS_READ.test(line)).toBe(true);
});

// Порт печати входа пишет через console: запись в поток обрывает вывод при немедленном выходе (128 КиБ).
test('main.ts после проводника печатает только через console.log и console.error', () => {
	const text = readFileSync(join(import.meta.dir, 'main.ts'), 'utf8');
	const entry = text.slice(text.indexOf('const print'));
	expect(entry).toContain('console.log(');
	expect(entry).toContain('console.error(');
	expect(entry.match(STREAM_WRITE) ?? []).toStrictEqual([]);
});

// Сторож шире одного `.write(`: writeSync, Bun.stdout.writer() и любое упоминание stdout/stderr.
const STREAM_WRITE = /\.write\w*\(|\bstd(?:out|err)\b/g;
test.each(['fs.writeSync(1, s)', 'Bun.stdout.writer()', 'process.stdout.write(s)'])(
	'регулярка печати входа ловит запись в поток: %s',
	(line) => {
		expect(line.match(STREAM_WRITE)).not.toBeNull();
	},
);

// Вход — два оператора: всё остальное, включая чтение процесса, делает обёртка main.ts.
test('cli.ts — вход в две строки: импорт обёртки и вызов со своим каталогом', () => {
	const lines = readFileSync(join(import.meta.dir, 'cli.ts'), 'utf8')
		.split('\n')
		.filter((l) => l.trim() !== '');
	expect(lines).toStrictEqual([
		'#!/usr/bin/env bun',
		"import { main } from './main.ts';",
		"await main(new URL('..', import.meta.url));",
	]);
	expect(lines).toHaveLength(3);
});

// Строка 5 приёмки: сквозных запусков cli.ts мало и они в двух файлах; остальное идёт в процессе.
test('сквозных запусков cli.ts вне блока проводника — не больше пятнадцати, в двух файлах', () => {
	const BLOCK = "describe('stack repo-rules', () => {";
	const launches: Record<string, number> = {};
	const aliased: string[] = [];
	for (const f of new Bun.Glob('*.test.ts').scanSync(import.meta.dir)) {
		if (f === 'source-guards.test.ts') continue;
		let text = readFileSync(join(import.meta.dir, f), 'utf8');
		// Псевдоним при импорте прячет запуск от счёта: красный тест называет файл-нарушитель.
		if (/\brunCli\s+as\b|\bCLI\s+as\b/.test(text)) aliased.push(f);
		if (f === 'cli.test.ts') {
			const at = text.indexOf(BLOCK);
			expect(at).toBeGreaterThan(0);
			text = text.slice(0, at);
		}
		// Список импорта — не запуск. Запуск — вызов runCli или константа CLI среди аргументов.
		const body = text.replace(/^import[\s\S]*?;\n/gm, '');
		const n = body.match(/\brunCli\(|[,[(]\s*CLI\s*[,\])]/g)?.length ?? 0;
		if (n > 0) launches[f] = n;
	}
	expect(aliased).toStrictEqual([]);
	expect(Object.keys(launches).toSorted()).toStrictEqual([
		'cli.test.ts',
		'owner-cli-guardrails-gitleaks.test.ts',
	]);
	expect(Object.values(launches).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(15);
});

// Запуски входа acme процессом дороги: они живут в одном файле и их немного.
test('запуски входа acme — только в acme.test.ts, не больше восьми', () => {
	const launches: Record<string, number> = {};
	const aliased: string[] = [];
	for (const f of new Bun.Glob('*.test.ts').scanSync(import.meta.dir)) {
		if (f === 'source-guards.test.ts') continue;
		const text = readFileSync(join(import.meta.dir, f), 'utf8');
		// Псевдоним при импорте прячет запуск от счёта: красный тест называет файл-нарушитель.
		if (/\brunAcme\s+as\b/.test(text)) aliased.push(f);
		// Список импорта — не запуск.
		const body = text.replace(/^import[\s\S]*?;\n/gm, '');
		const n = body.match(/\brunAcme\(/g)?.length ?? 0;
		if (n > 0) launches[f] = n;
	}
	expect(aliased).toStrictEqual([]);
	expect(Object.keys(launches)).toStrictEqual(['acme.test.ts']);
	expect(Object.values(launches).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(8);
});

// Имена канона владельца живут в его настройках, не в исходниках движка (спецификация, «Чего нельзя допустить»).
const ENGINE_SOURCES = readdirSync(import.meta.dir).filter(
	(f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.startsWith('testkit'),
);
// Имена удалённых констант собраны из частей: цельным словом они в тесте были бы остатком удалённого для cite-check.
const REMOVED = [
	['PROF', 'ILES'],
	['STACK_CONFIG_', 'FILE'],
	['SCO', 'PE'],
	['DEPRECATED_', 'GROUPS'],
	['STACK_RENOVATE_', 'PRESET'],
	['SEED_', 'CHECKS'],
	['PEERS_', 'BASELINE'],
].map((p) => p.join(''));
const OWNER_NAMES = new RegExp(
	String.raw`\.stack\.jsonc|node\|contracts\|infra|@alxwlw/stack|\b(?:${REMOVED.join('|')})\b`,
	'g',
);

// Имена из частей закреплены в обратном написании: опечатка в части, даже при той же длине, краснит тест.
test('имена удалённых констант собраны без опечаток', () => {
	expect(REMOVED.map((s) => [...s].toReversed().join(''))).toStrictEqual([
		'SELIFORP',
		'ELIF_GIFNOC_KCATS',
		'EPOCS',
		'SPUORG_DETACERPED',
		'TESERP_ETAVONER_KCATS',
		'SKCEHC_DEES',
		'ENILESAB_SREEP',
	]);
});

test('граница слова: удалённое имя внутри длинного идентификатора не ловится', () => {
	expect(`${REMOVED[2]}D`.match(OWNER_NAMES)).toBeNull();
	expect(`D${REMOVED[2]}`.match(OWNER_NAMES)).toBeNull();
});

test('сторож имён видит исходники', () => {
	expect(ENGINE_SOURCES.length).toBeGreaterThanOrEqual(50);
	expect(ENGINE_SOURCES).toContain('canon-settings.ts');
	expect(ENGINE_SOURCES).not.toContain('testkit-sources.ts');
});

test.each(ENGINE_SOURCES)('%s не называет имена канона владельца', (file) => {
	expect(readFileSync(join(import.meta.dir, file), 'utf8').match(OWNER_NAMES) ?? []).toStrictEqual(
		[],
	);
});

test.each([
	"'.stack.jsonc'",
	"'--profile is required: <node|contracts|infra>'",
	"'./node_modules/@alxwlw/stack/schema.json'",
	`${REMOVED[0]}.join`,
	`join(repoRoot, ${REMOVED[1]})`,
	`name.startsWith(${REMOVED[2]})`,
])('регулярка имён канона владельца ловит: %s', (sample) => {
	expect(sample.match(OWNER_NAMES)).not.toBeNull();
});

// Имя владельца в тексте исходника: вне import-спецификаторов пакета repo-rules оно называет канон.
const OWNER_SCOPE = 'alx' + 'wlw';
const REPO_RULES_IMPORT = new RegExp(
	String.raw`from '@${OWNER_SCOPE}/repo-rules'|import\('@${OWNER_SCOPE}/repo-rules'\)`,
	'g',
);
const withoutImports = (text: string): string => text.replace(REPO_RULES_IMPORT, '');

test.each(ENGINE_SOURCES)('%s не называет владельца вне импорта repo-rules', (file) => {
	const text = withoutImports(readFileSync(join(import.meta.dir, file), 'utf8'));
	expect(text.split('\n').filter((l) => l.includes(OWNER_SCOPE))).toStrictEqual([]);
});

test.each([
	"'github>alxwlw/stack//renovate/canon.json5#v1'",
	'// пакет @alxwlw/repo-rules',
	"import x from '@alxwlw/tsconfig';",
])('сторож владельца ловит: %s', (sample) => {
	expect(withoutImports(sample).includes(OWNER_SCOPE)).toBe(true);
});

test.each([
	"import { runRepoRules } from '@alxwlw/repo-rules';",
	"await import('@alxwlw/repo-rules')",
])('сторож владельца не ловит импорт repo-rules: %s', (sample) => {
	expect(withoutImports(sample).includes(OWNER_SCOPE)).toBe(false);
});

// Профили владельца: имя профиля в коде движка — строковый литерал или `--profile <имя>`.
// `node` — ещё и пин тулчейна, поэтому слово ловится только у имён без одноимённого инструмента.
const TOOL_HOMONYMS = ['node'];
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const profileHits = (text: string, name: string): string[] => {
	const q = escape(name);
	const parts = [String.raw`(['"\`])${q}\1`, String.raw`--profile ${q}`];
	if (!TOOL_HOMONYMS.includes(name)) parts.push(String.raw`(?<![\w.])${q}(?![\w:])`);
	return text.match(new RegExp(parts.join('|'), 'g')) ?? [];
};
// Три места toolchain-pins.ts, где `node` — инструмент, а не профиль.
const PINS_TOOL_FRAGMENTS = [
	"'node' | 'bun'",
	"'node-version': 'node'",
	"image[1] === 'node' ? 'node' : 'bun'",
];
// Места, где `node` — пин инструмента из .prototools, а не профиль: таблица RULE_PINS и два чтения пина.
const TOOL_FRAGMENTS: Record<string, string[]> = {
	'toolchain-pins.ts': PINS_TOOL_FRAGMENTS,
	'rule-settings.ts': ["['node']"],
	'deps.ts': ["pinOf(canon.pins, 'node')", "pinOf(canon.pins, 'node')"],
};
const readForProfiles = (file: string): string => {
	let text = readFileSync(join(import.meta.dir, file), 'utf8');
	for (const frag of TOOL_FRAGMENTS[file] ?? []) {
		if (!text.includes(frag)) throw new Error(`${file}: нет фрагмента ${frag}`);
		text = text.replace(frag, '');
	}
	return text;
};

test('имена профилей владельца прочитаны из канона', () => {
	expect(OWNER_SOURCE.settings.profiles.length).toBeGreaterThan(0);
	expect(OWNER_SOURCE.settings.profiles).toContain('node');
});

test.each(ENGINE_SOURCES)('%s не называет профили владельца', (file) => {
	const text = readForProfiles(file);
	const hits = OWNER_SOURCE.settings.profiles.flatMap((p) => profileHits(text, p));
	expect(hits).toStrictEqual([]);
});

test.each([
	["cfg.profile === 'contracts'", 'contracts'],
	["['node', 'infra']", 'infra'],
	["['node', 'infra']", 'node'],
	['--profile node', 'node'],
	['профиль infra', 'infra'],
])('сторож профилей ловит: %s', (sample, name) => {
	expect(profileHits(sample, name).length).toBeGreaterThan(0);
});

test.each(['node_modules', 'pins.node', "from 'node:fs'", 'engines.node'])(
	'сторож профилей не ловит: %s',
	(sample) => {
		expect(profileHits(sample, 'node')).toStrictEqual([]);
	},
);

// Своё место на диске знает только вход: движок получает каталог канона параметром.
const OWN_PLACE =
	/import\.meta\.(?:url|dirname|dir|filename|path)\b|\b__dirname\b|\b__filename\b|\bcanonDir\b/;
// Файлы движка рядом с ним (не канон): их место на диске — исходник самого движка.
const OWN_FILE_FRAGMENTS: Record<string, string[]> = {
	'guardrails-markdownlint.ts': [
		"new URL('./markdownlint-run.ts', import.meta.url)",
		"new URL('./markdownlint-run.bunfig.toml', import.meta.url)",
	],
};
const readWithoutOwnFiles = (file: string): string => {
	let text = readFileSync(join(import.meta.dir, file), 'utf8');
	for (const frag of OWN_FILE_FRAGMENTS[file] ?? []) {
		if (!text.includes(frag)) throw new Error(`${file}: нет фрагмента ${frag}`);
		text = text.replace(frag, '');
	}
	return text;
};

test.each(ENGINE_SOURCES.filter((f) => f !== 'cli.ts'))(
	'%s не знает своего места на диске',
	(file) => {
		expect(readWithoutOwnFiles(file).match(new RegExp(OWN_PLACE, 'g')) ?? []).toStrictEqual([]);
	},
);

test.each([
	"join(dirname(fileURLToPath(import.meta.url)), '..', 'canon')",
	'import.meta.dir',
	`${['canon', 'Dir'].join('')}()`,
	'__dirname',
])('сторож своего места ловит: %s', (sample) => {
	expect(OWN_PLACE.test(sample)).toBe(true);
});

test.each(["import.meta.resolve('markdownlint-cli2')", 'import.meta.main', 'OWNER_CANON.dir'])(
	'сторож своего места не ловит: %s',
	(sample) => {
		expect(OWN_PLACE.test(sample)).toBe(false);
	},
);
