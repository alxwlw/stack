import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { OWNER_SOURCE } from './testkit-owner.ts';

// Каталог исходников движка: соседний пакет, сторожа стороны канона читают его файлы отсюда.
const ENGINE_DIR = join(import.meta.dir, '..', '..', 'engine', 'src');

// Сторож стороны канона: имена и вход владельца знает только она (решение 5 плана фазы 4 разделения движка).
// Код функции команды и боевых портов получает окружение, cwd и argv параметрами: прочитанное из процесса
// делает тест в процессе зависимым от места запуска (в GitHub Actions GITHUB_ACTIONS=true меняет группы).
// Любое упоминание процесса: окружение, argv и выход, в том числе через Bun.env и деструктуризацию.
const PROCESS_READ = /\bprocess\b|Bun\.(?:env|argv)/;

test.each(['cli.mjs'])('%s не читает процесс: ни окружения, ни cwd, ни argv, ни выхода', (file) => {
	const text = readFileSync(join(import.meta.dir, file), 'utf8');
	expect(text.match(new RegExp(PROCESS_READ, 'g')) ?? []).toStrictEqual([]);
});

// Вход — два оператора: всё остальное, включая чтение процесса, делают start.mjs и main.ts движка.
test('cli.mjs — вход в три строки: shebang node, импорт start и вызов со своим каталогом', () => {
	const lines = readFileSync(join(import.meta.dir, 'cli.mjs'), 'utf8')
		.split('\n')
		.filter((l) => l.trim() !== '');
	expect(lines).toStrictEqual([
		'#!/usr/bin/env node',
		"import { start } from '@alxwlw/stack-engine/start';",
		"await start(new URL('..', import.meta.url));",
	]);
	expect(lines).toHaveLength(3);
});

// Строка 5 приёмки: сквозных запусков cli.mjs мало и они в двух файлах; остальное идёт в процессе. Тесты движка
// запускают процесс входом acme (его считает сторож в source-guards.test.ts), здесь — запуски входа владельца.
test('сквозных запусков cli.mjs — не больше пятнадцати, в двух файлах', () => {
	const launches: Record<string, number> = {};
	const aliased: string[] = [];
	for (const f of new Bun.Glob('*.test.ts').scanSync(import.meta.dir)) {
		if (f === 'owner-guards.test.ts') continue;
		const text = readFileSync(join(import.meta.dir, f), 'utf8');
		// Псевдоним при импорте прячет запуск от счёта: красный тест называет файл-нарушитель.
		if (/\brunCli\s+as\b|\bCLI\s+as\b/.test(text)) aliased.push(f);
		// Список импорта — не запуск. Запуск — вызов runCli или константа CLI среди аргументов.
		const body = text.replace(/^import[\s\S]*?;\n/gm, '');
		const n = body.match(/\brunCli\(|[,[(]\s*CLI\s*[,\])]/g)?.length ?? 0;
		if (n > 0) launches[f] = n;
	}
	expect(aliased).toStrictEqual([]);
	expect(Object.keys(launches).toSorted()).toStrictEqual([
		'owner-cli-guardrails-gitleaks.test.ts',
		'owner-cli.test.ts',
	]);
	expect(Object.values(launches).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(15);
});

// Тесты и помощники канона зовут repo-rules через inProcessRepoRules; то же для движка и tests/ держит
// repo-rules-port.test.ts. Динамический импорт читает экспорты пакета и сюда не входит.
test('тесты не импортируют main repo-rules: он зовётся через inProcessRepoRules', () => {
	const files = [...new Bun.Glob('*.ts').scanSync(import.meta.dir)].toSorted();
	expect(files).toContain('testkit-owner.ts');
	const direct = files.filter((f) =>
		new Bun.Transpiler({ loader: 'ts' })
			.scanImports(readFileSync(join(import.meta.dir, f), 'utf8'))
			.some((i) => i.kind === 'import-statement' && i.path === '@alxwlw/repo-rules'),
	);
	expect(direct).toStrictEqual([]);
});

// Имена канона владельца живут в его настройках, не в исходниках движка (спецификация, «Чего нельзя допустить»).
const ENGINE_SOURCES = readdirSync(ENGINE_DIR).filter(
	(f) => /\.(?:ts|mts|mjs)$/.test(f) && !f.endsWith('.test.ts') && !f.startsWith('testkit'),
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
	expect(ENGINE_SOURCES).toContain('start.mjs');
	expect(ENGINE_SOURCES).toContain('start-exports.d.mts');
	expect(ENGINE_SOURCES).not.toContain('testkit-sources.ts');
});

test.each(ENGINE_SOURCES)('%s не называет имена канона владельца', (file) => {
	expect(readFileSync(join(ENGINE_DIR, file), 'utf8').match(OWNER_NAMES) ?? []).toStrictEqual([]);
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
	const text = withoutImports(readFileSync(join(ENGINE_DIR, file), 'utf8'));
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
// Места, где `node` — инструмент, а не профиль: таблица RULE_PINS, два чтения пина и имя шима proto.
const TOOL_FRAGMENTS: Record<string, string[]> = {
	'start.mjs': ["env['PROTO_SHIM_NAME'] !== 'node'"],
	'toolchain-pins.ts': PINS_TOOL_FRAGMENTS,
	'rule-settings.ts': ["['node']"],
	'deps.ts': ["pinOf(canon.pins, 'node')", "pinOf(canon.pins, 'node')"],
	// Бинарником node запускается npm CLI при публикации.
	'release.ts': ["spawnSync('node'"],
};
const readForProfiles = (file: string): string => {
	let text = readFileSync(join(ENGINE_DIR, file), 'utf8');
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

// Сторож сторон (решение 5): тесты движка не знают канон владельца. Граница — префикс имени файла:
// сторона канона — owner-*.test.ts и testkit-owner*.ts, прочее — сторона движка.
const ENGINE_SIDE: readonly string[] = readdirSync(ENGINE_DIR)
	.filter((f) => f.endsWith('.test.ts') || (f.startsWith('testkit') && f.endsWith('.ts')))
	.filter((f) => !f.startsWith('owner-') && !f.startsWith('testkit-owner'))
	.toSorted();

// Перечисленные фрагменты стороны движка читаются отдельно от остального текста: файл → фрагменты, по одному
// на вхождение; фрагмент, которого в файле нет, — нарушение.
const ENGINE_OWN_PLACE: Readonly<Record<string, readonly string[]>> = {
	// Тесты исходников: их место на диске — каталог src/ самого движка.
	'pr-base.test.ts': [
		'scanSync(import.meta.dir)',
		'join(import.meta.dir, f)',
		'scanSync(import.meta.dir)',
		'join(import.meta.dir, f)',
	],
	// Корень репозитория — не пакет канона.
	'repo-walk.test.ts': ["join(import.meta.dir, '..', '..', '..')"],
	'testkit.ts': ['repoRoot(import.meta.dir, process.cwd())'],
	// Пробный набор вне репозитория импортирует testkit по абсолютному пути.
	'testkit.test.ts': ["join(import.meta.dir, 'testkit.ts')"],
	// Тест CLI читает соседний пакет repo-rules, не канон.
	'cli.test.ts': ["join(import.meta.dir, '../../repo-rules/src/cli.mjs')"],
	// Подставной канон «acme» пишет вход, который зовёт start.mjs движка по абсолютному пути.
	'testkit-acme.ts': [
		"join(import.meta.dir, 'start.mjs')",
		"new URL('..', import.meta.url)",
		// package.json самого движка: с его версией сверяется вывод --version.
		"join(import.meta.dir, '..', 'package.json')",
	],
	// Текст пробного входа — как у пакета канона.
	'start.test.ts': ["new URL('..', import.meta.url)"],
	// Ожидаемый текст входа созданного пакета канона.
	'create.test.ts': ["new URL('..', import.meta.url)"],
	// Сторож исходников читает src/ движка; два фрагмента guardrails-markdownlint.ts, фрагменты main.ts и create.ts
	// и пять образцов — его данные.
	'source-guards.test.ts': [
		'join(import.meta.dir, file)',
		"join(import.meta.dir, 'main.ts')",
		'scanSync(import.meta.dir)',
		'join(import.meta.dir, f)',
		'readdirSync(import.meta.dir)',
		"new URL('./markdownlint-run.ts', import.meta.url)",
		"new URL('./markdownlint-run.bunfig.toml', import.meta.url)",
		"new URL('../package.json', import.meta.url)",
		// То же место у author-main.ts — образец сторожа.
		"new URL('../package.json', import.meta.url)",
		"new URL('../template/', import.meta.url)",
		'join(import.meta.dir, file)',
		"join(dirname(fileURLToPath(import.meta.url)), '..', 'canon')",
		"'import.meta.dir'",
		"'__dirname'",
		"import.meta.resolve('markdownlint-cli2')",
		"'import.meta.main'",
	],
};
// Места, где `node` — инструмент (пин, engines.node), а не профиль.
const ENGINE_TOOL_FRAGMENTS: Readonly<Record<string, readonly string[]>> = {
	'toolchain-pins.test.ts': Array.from({ length: 5 }, () => "tool: 'node'"),
	'check.test.ts': ['"node": "^24"', '"node": "^24"'],
	'rule-samples.test.ts': ['"node": "^24"'],
	'canon-pins.test.ts': [
		"['node']",
		'needs the "node" pin',
		'needs the "node" pin',
		"{ node: '26.8.1' }, 'node'",
		"{}, 'node'",
	],
	// Бинарник node запускает вход канона.
	'start.test.ts': ["spawnSync('node'", "join(dir, 'node')", "const TOOL = 'node'"],
	// Бинарник node запускает вход stack-engine: под node и по ссылке без bun на PATH.
	'author.test.ts': ["spawnSync('node'", "join(dir, 'node')"],
	'deps.test.ts': ['"node": "^24"', '"node": "^25"', '"node": 20'],
	'testkit.ts': ['"node": ">=26.8.1"'],
	// Бинарник node запускает repo-rules как отдельную программу для сравнения с проводником.
	'cli.test.ts': ["['node', RR_BIN, ...args]"],
};

// Имя владельца в тексте стороны движка, по одному фрагменту на вхождение (проверка (д)).
const ENGINE_OWNER_FRAGMENTS: Readonly<Record<string, readonly string[]>> = {
	// Отрицательное утверждение сквозного теста acme: вывод на каноне acme не несёт имён владельца, поэтому
	// регулярное выражение поиска называет их само.
	'acme.test.ts': ['/alxwlw|\\.stack\\.jsonc|\\bstack\\b/g'],
};

// Вычитает фрагменты по одному вхождению; нехватку фрагмента возвращает нарушением своей проверки.
const withoutFragments = (
	text: string,
	frags: readonly string[],
	check: string,
): { text: string; missing: string[] } => {
	const missing: string[] = [];
	let rest = text;
	for (const frag of frags) {
		if (!rest.includes(frag)) missing.push(`${check}: missing fragment ${frag}`);
		else rest = rest.replace(frag, '');
	}
	return { text: rest, missing };
};

const IMPORT_OWNER =
	/\b(?:from|import|require)\s*\(?\s*(['"`])(\.\/(?:testkit-owner[\w.-]*|owner-[\w.-]*|cli\.mjs))\1/g;
const OWNER_TEXT =
	/packages\/stack|(['"`])packages\1\s*[,+]\s*(['"`])stack\2|(['"`])packages\/\3\s*\+\s*(['"`])stack\4|\bfixtures\b|\bcanonDir\b/g;
const IMPORT_META = /\bimport\.meta(?:\.\w+)?|\b__dirname\b|\b__filename\b/g;
const OWNER_IMPORT_OK = /from '@alxwlw\/repo-rules'|import\('@alxwlw\/repo-rules'\)/g;

// Все файлы пакета движка, по имени: сторож раскладки сверяет их со стороной канона.
const ENGINE_FILES = readdirSync(ENGINE_DIR).toSorted();

// Выход движка к пакету канона. Относительный выход из packages/engine/src закрыт целиком: рядом с движком
// не лежит ничего, что ему нужно, а чужой канон лежит рядом с ним же. Путь `../../repo-rules/…` в тексте
// разрешён: repo-rules — пакет продукта на стороне движка (решение 7 спеки), его эта проверка не трогает.
const PACKAGE_IMPORT = /\b(?:from|import|require)\s*\(?\s*(['"`])(\.\.\/[^'"`]*)\1/g;
const PACKAGE_TEXT = /packages\/stack|\.\.\/stack\/|(['"`])(?:\.\.|packages)\1\s*,\s*\1stack\1/g;

// Строки `import: <спецификатор>`, затем `text: <совпадение>`, каждый — по месту в тексте.
function packageEscapes(text: string): string[] {
	return [
		...[...text.matchAll(PACKAGE_IMPORT)].map((m) => `import: ${m[2]}`),
		...[...text.matchAll(PACKAGE_TEXT)].map((m) => `text: ${m[0]}`),
	];
}

// Нарушения файла стороны движка по проверкам (а)–(д) в этом порядке: «<проверка>: <фрагмент>».
function sideViolations(file: string, text?: string): string[] {
	const source = text ?? readFileSync(join(ENGINE_DIR, file), 'utf8');
	const out: string[] = [];
	// (а) импорт помощников и тестов стороны канона и входа cli.mjs
	for (const m of source.matchAll(IMPORT_OWNER)) out.push(`import: ${m[2]}`);
	// (б) путь в пакет канона, fixtures, canonDir
	for (const m of source.matchAll(OWNER_TEXT)) out.push(`text: ${m[0]}`);
	// (в) import.meta — только во фрагментах ENGINE_OWN_PLACE
	const place = withoutFragments(source, ENGINE_OWN_PLACE[file] ?? [], 'import.meta');
	out.push(...place.missing);
	for (const m of place.text.matchAll(IMPORT_META)) out.push(`import.meta: ${m[0]}`);
	// (г) имена профилей владельца, кроме `node` — инструмента в ENGINE_TOOL_FRAGMENTS
	const tool = withoutFragments(source, ENGINE_TOOL_FRAGMENTS[file] ?? [], 'profile');
	out.push(...tool.missing);
	for (const p of OWNER_SOURCE.settings.profiles) {
		for (const hit of profileHits(tool.text, p)) out.push(`profile: ${hit}`);
	}
	// (д) alxwlw — только в импорте @alxwlw/repo-rules
	const named = withoutFragments(
		source.replace(OWNER_IMPORT_OK, ''),
		ENGINE_OWNER_FRAGMENTS[file] ?? [],
		'owner',
	);
	out.push(...named.missing);
	for (const m of named.text.matchAll(/\S*alxwlw\S*/g)) {
		out.push(`owner: ${m[0]}`);
	}
	return out;
}

test('сторона движка: файлы перечислены, сторона канона в них не попала', () => {
	expect(ENGINE_SIDE).toContain('testkit.ts');
	expect(ENGINE_SIDE).toContain('acme.test.ts');
	expect(ENGINE_SIDE).toContain('source-guards.test.ts');
	expect(
		ENGINE_SIDE.filter((f) => f.startsWith('owner-') || f.startsWith('testkit-owner')),
	).toStrictEqual([]);
	expect(ENGINE_SIDE).toStrictEqual(ENGINE_SIDE.toSorted());
});

test('сторона движка не знает канон владельца: каждый файл чист', () => {
	const dirty = Object.fromEntries(
		ENGINE_SIDE.map((f) => [f, sideViolations(f)] as const).filter(([, v]) => v.length > 0),
	);
	expect(dirty).toStrictEqual({});
});

test('ENGINE_OWN_PLACE, ENGINE_TOOL_FRAGMENTS и ENGINE_OWNER_FRAGMENTS называют только файлы стороны движка', () => {
	for (const f of [
		...Object.keys(ENGINE_OWN_PLACE),
		...Object.keys(ENGINE_TOOL_FRAGMENTS),
		...Object.keys(ENGINE_OWNER_FRAGMENTS),
	]) {
		expect(ENGINE_SIDE).toContain(f);
	}
});

test.each([
	["import { OWNER_CANON } from './testkit-owner.ts';", ['import: ./testkit-owner.ts']],
	[
		"import { initRepo } from './testkit-owner-acceptance.ts';",
		['import: ./testkit-owner-acceptance.ts'],
	],
	["await import('./testkit-owner.ts')", ['import: ./testkit-owner.ts']],
	["import { x } from './owner-dogfood.test.ts';", ['import: ./owner-dogfood.test.ts']],
	["join(ROOT, 'packages/stack/canon')", ['text: packages/stack']],
	["join(ROOT, 'packages', 'stack')", ["text: 'packages', 'stack'"]],
	['join(ROOT, `packages`, `stack`)', ['text: `packages`, `stack`']],
	['join(ROOT, "packages", "stack")', ['text: "packages", "stack"']],
	["'packages/' + 'stack'", ["text: 'packages/' + 'stack'"]],
	["import { OWNER_CANON as C } from './testkit-owner.ts';", ['import: ./testkit-owner.ts']],
	['await import("./testkit-owner.ts")', ['import: ./testkit-owner.ts']],
	['await import(`./owner-dogfood.test.ts`)', ['import: ./owner-dogfood.test.ts']],
	["await import(\n\t'./testkit-owner.ts',\n)", ['import: ./testkit-owner.ts']],
	["import { x } from './cli.mjs';", ['import: ./cli.mjs']],
	["const FIXTURES = 'fixtures';", ['text: fixtures']],
	['canonDir()', ['text: canonDir']],
	["join(import.meta.dir, '..', 'canon')", ['import.meta: import.meta.dir']],
	["join(__dirname, '..', 'canon')", ['import.meta: __dirname']],
	["readFileSync(__filename, 'utf8')", ['import.meta: __filename']],
	["require('./testkit-owner.ts')", ['import: ./testkit-owner.ts']],
	["profile: 'node'", ["profile: 'node'"]],
	['profile: "node"', ['profile: "node"']],
	['`--profile node`', ['profile: --profile node']],
	["['--profile', 'contracts']", ["profile: 'contracts'"]],
	["appliesTo: ['infra']", ["profile: 'infra'"]],
	["'@alxwlw/stack'", ["owner: '@alxwlw/stack'"]],
	[
		"'github>alxwlw/stack//renovate/canon.json5#v1'",
		["owner: 'github>alxwlw/stack//renovate/canon.json5#v1'"],
	],
])('сторож сторон ловит: %s', (sample, expected) => {
	expect(sideViolations('sample.test.ts', sample)).toStrictEqual(expected);
});

test.each([
	"import { main } from '@alxwlw/repo-rules';",
	"await import('@alxwlw/repo-rules')",
	"import { ROOT } from './testkit.ts';",
	"pins: { node: '25.4.1' }",
	'\'node = "25.4.1"\\n\'',
	"profile: 'app'",
	"join(ROOT, 'packages', 'other')",
	"import { x } from './cli.test.ts';",
	"'@test/stack'",
])('сторож сторон не ловит: %s', (sample) => {
	expect(sideViolations('sample.test.ts', sample)).toStrictEqual([]);
});

test('фрагмент таблицы вычитается из проверки, а его отсутствие — нарушение', () => {
	const files = new Set([
		...Object.keys(ENGINE_OWN_PLACE),
		...Object.keys(ENGINE_TOOL_FRAGMENTS),
		...Object.keys(ENGINE_OWNER_FRAGMENTS),
	]);
	for (const file of files) {
		const place = ENGINE_OWN_PLACE[file] ?? [];
		const tool = ENGINE_TOOL_FRAGMENTS[file] ?? [];
		const named = ENGINE_OWNER_FRAGMENTS[file] ?? [];
		expect(sideViolations(file, [...place, ...tool, ...named].join('\n'))).toStrictEqual([]);
		expect(sideViolations(file, '')).toStrictEqual([
			...place.map((f) => `import.meta: missing fragment ${f}`),
			...tool.map((f) => `profile: missing fragment ${f}`),
			...named.map((f) => `owner: missing fragment ${f}`),
		]);
	}
});

const ACME_NEGATIVE = '/alxwlw|\\.stack\\.jsonc|\\bstack\\b/g';

test('исключение (д): фрагмент acme.test.ts проходит, прочее имя владельца в нём и тот же фрагмент в другом файле — нет', () => {
	expect(sideViolations('acme.test.ts', `t.match(${ACME_NEGATIVE})`)).toStrictEqual([]);
	expect(
		sideViolations('acme.test.ts', `t.match(${ACME_NEGATIVE}); '@alxwlw/stack'`),
	).toStrictEqual(["owner: '@alxwlw/stack'"]);
	expect(sideViolations('sample.test.ts', `t.match(${ACME_NEGATIVE})`)).toStrictEqual([
		`owner: t.match(${ACME_NEGATIVE})`,
	]);
});

test('раскладка: в пакете канона — вход и тесты канона, в пакете движка — ни одного из них', () => {
	const canon = readdirSync(import.meta.dir).toSorted();
	expect(canon).toContain('cli.mjs');
	expect(
		canon.filter(
			(f) =>
				f !== 'cli.mjs' &&
				!/^owner-.+\.test\.ts$/.test(f) &&
				!/^testkit-owner(?:-acceptance)?\.ts$/.test(f),
		),
	).toStrictEqual([]);
	expect(ENGINE_FILES).toContain('main.ts');
	expect(ENGINE_FILES).toContain('testkit.ts');
	expect(
		ENGINE_FILES.filter(
			(f) => f === 'cli.mjs' || f.startsWith('owner-') || f.startsWith('testkit-owner'),
		),
	).toStrictEqual([]);
});

test('движок не выходит к пакету канона: ни один файл packages/engine/src', () => {
	const hits = Object.fromEntries(
		ENGINE_FILES.map(
			(f) => [f, packageEscapes(readFileSync(join(ENGINE_DIR, f), 'utf8'))] as const,
		).filter(([, v]) => v.length > 0),
	);
	expect(hits).toStrictEqual({});
});

test.each([
	[
		"import { main } from '../../stack/src/cli.mjs';",
		['import: ../../stack/src/cli.mjs', 'text: ../stack/'],
	],
	["import pkg from '../package.json' with { type: 'json' };", ['import: ../package.json']],
	['await import("../x.ts")', ['import: ../x.ts']],
	['require(`../../stack/package.json`)', ['import: ../../stack/package.json', 'text: ../stack/']],
	["readFileSync(join(ROOT, 'packages/stack/schema.json'))", ['text: packages/stack']],
	["join(import.meta.dir, '..', '..', 'stack', 'canon')", ["text: '..', 'stack'"]],
	['join(dir, "..", "stack")', ['text: "..", "stack"']],
	["join(ROOT, 'packages', 'stack')", ["text: 'packages', 'stack'"]],
	["const p = '../../stack/canon';", ['text: ../stack/']],
])('выход к канону ловится: %s', (sample, expected) => {
	expect(packageEscapes(sample)).toStrictEqual(expected);
});

test.each([
	"import { main } from '@alxwlw/stack-engine';",
	"import { run } from '@alxwlw/repo-rules';",
	"import { canonFor } from './canon.ts';",
	"join(import.meta.dir, '../../repo-rules/src/cli.mjs')",
	"join(import.meta.dir, '..', '..', '..')",
	"join(ROOT, 'packages', 'engine')",
	"const name = 'stack';",
])('выход к канону не ловится: %s', (sample) => {
	expect(packageEscapes(sample)).toStrictEqual([]);
});
