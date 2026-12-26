import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { ROOT } from './testkit.ts';

// Код функции команды и боевых портов получает окружение, cwd и argv параметрами: прочитанное из процесса
// делает тест в процессе зависимым от места запуска (в GitHub Actions GITHUB_ACTIONS=true меняет группы).
// Входы вне списка и читают процесс по праву: main.ts (команда под bun) и start.mjs (запуск bun из-под node).
const NO_PROCESS = [
	'command.ts',
	'output.ts',
	'peers-port.ts',
	'repo-rules-port.ts',
	'sync-pr-port.ts',
	'guardrails-port.ts',
	'canon-package.ts',
	'args.ts',
	'author.ts',
	'create.ts',
	'release.ts',
	'rollout.ts',
	'schema-file.ts',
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

// Запуски входа acme процессом дороги: они живут в трёх файлах и их немного. Запуск — вызов runAcme или константа
// ACME_ENTRY среди аргументов (тест, которому нужны каналы и shell, зовёт вход сам).
test('запуски входа acme: в acme и cli .test.ts не больше двадцати одного, в start.test.ts — два', () => {
	const launches: Record<string, number> = {};
	const aliased: string[] = [];
	for (const f of new Bun.Glob('*.test.ts').scanSync(import.meta.dir)) {
		if (f === 'source-guards.test.ts') continue;
		const text = readFileSync(join(import.meta.dir, f), 'utf8');
		// Псевдоним при импорте прячет запуск от счёта: красный тест называет файл-нарушитель.
		if (/\brunAcme\s+as\b|\bACME_ENTRY\s+as\b/.test(text)) aliased.push(f);
		// Список импорта — не запуск.
		const body = text.replace(/^import[\s\S]*?;\n/gm, '');
		const n = body.match(/\brunAcme\(|[,[(]\s*ACME_ENTRY\s*[,\])]/g)?.length ?? 0;
		if (n > 0) launches[f] = n;
	}
	expect(aliased).toStrictEqual([]);
	expect(Object.keys(launches).toSorted()).toStrictEqual([
		'acme.test.ts',
		'cli.test.ts',
		'start.test.ts',
	]);
	// Два запуска start.test.ts — вход через ссылку и то, с чем его вывод сравнивается: они считаются отдельно.
	expect(launches['start.test.ts']).toBe(2);
	const others = (launches['acme.test.ts'] ?? 0) + (launches['cli.test.ts'] ?? 0);
	expect(others).toBeLessThanOrEqual(21);
});

// Исходники движка: не тесты и не помощники тестов.
const ENGINE_SOURCES = readdirSync(import.meta.dir).filter(
	(f) => /\.(?:ts|mjs)$/.test(f) && !f.endsWith('.test.ts') && !f.startsWith('testkit'),
);

test('сторожа исходников видят и .mjs', () => {
	expect(ENGINE_SOURCES).toContain('start.mjs');
});

// Своё место на диске знает только вход: движок получает каталог канона параметром.
const OWN_PLACE =
	/import\.meta\.(?:url|dirname|dir|filename|path)\b|\b__dirname\b|\b__filename\b|\bcanonDir\b/;
// Файлы движка рядом с ним (не канон): их место на диске — исходник самого движка.
const OWN_FILE_FRAGMENTS: Record<string, string[]> = {
	// package.json самого движка: его версию печатает --version.
	'main.ts': ["new URL('../package.json', import.meta.url)"],
	// То же у команды автора.
	'author-main.ts': ["new URL('../package.json', import.meta.url)"],
	// Шаблон репозитория канона — файлы пакета движка.
	'create.ts': ["new URL('../template/', import.meta.url)"],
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

test.each(ENGINE_SOURCES)('%s не знает своего места на диске', (file) => {
	expect(readWithoutOwnFiles(file).match(new RegExp(OWN_PLACE, 'g')) ?? []).toStrictEqual([]);
});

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

// Модули группы Guardrails берут корень временных каталогов из окружения прогона (tmpRoot). Процесс для них
// закрыт целиком: любое слово process (кроме process.execPath), Bun.env, вызов tmpdir, os.tmpdir и импорт
// node:os или node:process (псевдоним и деструктуризация не помогают).
const GROUP_MODULES = ENGINE_SOURCES.filter((f) => f.startsWith('guardrails'));
const GROUP_PROCESS_STATE =
	/\bprocess\b(?!\.execPath\b)|\bBun\.env\b|\btmpdir\s*\(|\bos\.tmpdir\b|\bfrom\s+['"](?:node:)?(?:os|process)['"]/;

test.each(GROUP_MODULES)('%s не читает процесс и os: ни process, ни Bun.env, ни tmpdir', (file) => {
	expect(readWithoutOwnFiles(file).match(new RegExp(GROUP_PROCESS_STATE, 'g')) ?? []).toStrictEqual(
		[],
	);
});

test('сторож группы видит модули группы', () => {
	expect(GROUP_MODULES).toContain('guardrails-walk.ts');
	expect(GROUP_MODULES).toContain('guardrails-tmp.ts');
});

test.each([
	"mkdtempSync(join(tmpdir(), 'x'))",
	'os.tmpdir()',
	'tmpdir ()',
	'Bun.env.TMPDIR',
	'const { env: e } = process;',
	"import { tmpdir as td } from 'node:os'; td()",
	"import { env } from 'node:process'; env.TMPDIR",
	"process['env'].TMPDIR",
	'const p = process; p.env.TMPDIR',
	'const f = os.tmpdir; f()',
	`${['process', 'env'].join('.')}.TMPDIR = d`,
])('сторож группы ловит: %s', (sample) => {
	expect(GROUP_PROCESS_STATE.test(sample)).toBe(true);
});

test.each(['tmpRoot(env)', 'cmd: process.execPath,', 'const t = tmpRoot(env);'])(
	'сторож группы не ловит: %s',
	(sample) => {
		expect(GROUP_PROCESS_STATE.test(sample)).toBe(false);
	},
);

// Обход и правило не знают имён инструментов: они читают записи списка. Единственное имя в этих
// файлах — префикс временного каталога копии.
const WALK_FILES = [
	'guardrails-walk.ts',
	'guardrails-tool.ts',
	'guardrails-bin.ts',
	'guardrails-tmp.ts',
	'guardrails-rule.ts',
];
const TOOL_NAME = /actionlint|shellcheck|gitleaks|hadolint|markdownlint|yamllint|\buv\b/i;
const withoutCopyPrefix = (text: string): string => text.replaceAll('stack-gitleaks-', '');

test.each(WALK_FILES)('обход и правило не знают имён инструментов: %s', (file) => {
	const text = readFileSync(join(ROOT, 'packages', 'engine', 'src', file), 'utf8');
	expect(withoutCopyPrefix(text).match(new RegExp(TOOL_NAME, 'gi')) ?? []).toStrictEqual([]);
});

test.each(['// spawn hadolint', "proto: 'uv'"])('сторож имён инструментов ловит: %s', (sample) => {
	expect(TOOL_NAME.test(withoutCopyPrefix(sample))).toBe(true);
});

test.each(["mkdtempSync(join(root, 'stack-gitleaks-'))", 'guardrails'])(
	'сторож имён инструментов не ловит: %s',
	(sample) => {
		expect(TOOL_NAME.test(withoutCopyPrefix(sample))).toBe(false);
	},
);

// Подставной порт группы — только `fakeGuardrailRunner` testkit. Сторож ищет два признака местного порта:
// имя прежнего помощника и ключ таблицы `[cmd, ...argv].join(' ')`; ключ записи журнала — `keyOf` / `rowKey`
// testkit-walk. Другие способы собрать ключ (шаблон, конкатенация) он не видит.
const FAKE_PORT =
	/\bfake[P]ort\b|\[\s*[\w.]+\s*,\s*\.\.\.\s*[\w.]+\s*\]\s*\.join\(\s*['"] ['"]\s*\)/;
const ENGINE_SRC = join(ROOT, 'packages', 'engine', 'src');
const GUARDRAIL_TESTS = readdirSync(ENGINE_SRC).filter(
	(f) => f.startsWith('guardrails') && f.endsWith('.test.ts'),
);

test.each(GUARDRAIL_TESTS)('подставной порт группы — только в testkit: %s', (file) => {
	expect(FAKE_PORT.test(readFileSync(join(ENGINE_SRC, file), 'utf8'))).toBe(false);
});

test('список файлов сторожа подставного порта', () => {
	expect(GUARDRAIL_TESTS).toContain('guardrails-walk.test.ts');
	expect(GUARDRAIL_TESTS).toContain('guardrails-hadolint-run.test.ts');
	expect(GUARDRAIL_TESTS.filter((f) => f.startsWith('testkit'))).toStrictEqual([]);
});

test.each([
	`function ${'fake'}Port(table) {`,
	"table[[cmd, ...argv].join(' ')]",
	"[c.cmd, ...c.argv].join(' ')",
])('сторож подставного порта ловит: %s', (sample) => {
	expect(FAKE_PORT.test(sample)).toBe(true);
});

test.each(['rowKey(cmd, argv)', 'keyOf(c)', "['a', 'b'].join(' ')"])(
	'сторож подставного порта не ловит: %s',
	(sample) => {
		expect(FAKE_PORT.test(sample)).toBe(false);
	},
);

// Имена ветки и хука идут из команды канона (names.ts): литералов владельца в исходниках не остаётся.
const OWNER_NAMES = /stack\/v|stack:post-sync/;

test.each(ENGINE_SOURCES)('%s не пишет имя ветки и хука литералом', (file) => {
	expect(readWithoutOwnFiles(file).match(new RegExp(OWNER_NAMES, 'g')) ?? []).toStrictEqual([]);
});

test.each(['const b = `stack/v${version}`;', "scripts?.['stack:post-sync']"])(
	'сторож имён ветки и хука ловит: %s',
	(sample) => {
		expect(OWNER_NAMES.test(sample)).toBe(true);
	},
);

// Правило пинов читает места и образы из параметров канона и не знает имён инструментов: они живут
// в канон-параметрах (в тестах — в подставном каноне), не в исходниках движка.
const PIN_RULE_FILES = [
	'toolchain-pins.ts',
	'toolchain-pins-rule.ts',
	'action-input-pins.ts',
	'action-input-pins-rule.ts',
];
const PIN_TOOL_NAME = /moon|\buv\b|playwright|astral|mcr\.microsoft|foundry/i;

test.each(PIN_RULE_FILES)('правило пинов не знает имён новых инструментов: %s', (file) => {
	const text = readFileSync(join(ENGINE_SRC, file), 'utf8');
	expect(text.match(new RegExp(PIN_TOOL_NAME, 'gi')) ?? []).toStrictEqual([]);
});

test.each(['// moonrepo', "tool: 'uv'", 'foundry-rs/foundry-toolchain'])(
	'сторож имён пинов ловит: %s',
	(sample) => {
		expect(PIN_TOOL_NAME.test(sample)).toBe(true);
	},
);

test.each(['tool: site.tool', 'values'])('сторож имён пинов не ловит: %s', (sample) => {
	expect(PIN_TOOL_NAME.test(sample)).toBe(false);
});
