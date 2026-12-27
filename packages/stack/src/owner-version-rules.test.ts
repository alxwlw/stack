import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BARE, catalogRefsFiles, put, repoDir } from '@alxwlw/stack-engine/internal/testkit.ts';
import { expect, test } from 'bun:test';

import { loadCanon, OWNER_SOURCE } from './testkit-owner.ts';
import { checkDir, initRepo, syncDir } from './testkit-owner-acceptance.ts';

// Приёмка включённых правил: каждый вид расхождения виден с каноном владельца, а не с тестовым. Версии — из
// канона, а не литералами: подъём пина не должен красить тест.
const CANON = loadCanon({ profile: 'node', with: ['libs'], exceptions: [] });
const PINS = CANON.pins;
const PLAYWRIGHT = CANON.catalogs.dev?.['@playwright/test'] ?? '';
const FOUNDRY = OWNER_SOURCE.settings.rules['action-input-pin']?.pins?.[0]?.version ?? '';
// Порог — решение владельца, не версия: бот его не двигает, поэтому литерал.
const AGE = 1440;

const read = (dir: string, path: string) => readFileSync(join(dir, path), 'utf8');

// Строки находок check: «код: путь — текст»; итоговая строка и пустые не входят.
const findings = (err: string) => err.split('\n').filter((l) => /^[a-z][a-z-]*: \S+ — /.test(l));

const workflow = (step: string) => `jobs:\n  a:\n    steps:\n${step}`;

type Case = {
	name: string;
	file: string;
	// Испорченный файл: текст или функция от файла, который записал sync.
	broken: string | ((synced: string) => string);
	// Строка находки check до sync.
	finding: string;
	// Файл после sync: текст; { has } — строка, которую sync дописывает (порядок ключей файла он не хранит);
	// null — замены у правила нет, sync файл не меняет.
	fixed: string | { has: string } | null;
};

const PIN_NOTE = 'pin copies follow .prototools';

const CASES: Case[] = [
	{
		name: 'копия пина moon в Dockerfile',
		file: 'Dockerfile',
		broken: 'FROM scratch\nRUN npm install -g @moonrepo/cli@2.0.0\n',
		finding: `toolchain-pin: Dockerfile — moon 2.0.0 instead of ${PINS.moon} (line 2): ${PIN_NOTE}`,
		fixed: `FROM scratch\nRUN npm install -g @moonrepo/cli@${PINS.moon}\n`,
	},
	{
		name: 'установщик moon в run',
		file: '.github/workflows/installer.yml',
		broken: workflow(
			'      - run: curl -fsSL https://moonrepo.dev/install/moon.sh | bash -s -- 2.0.0\n',
		),
		finding: `toolchain-pin: .github/workflows/installer.yml — moon 2.0.0 instead of ${PINS.moon} (line 4): ${PIN_NOTE}`,
		fixed: workflow(
			`      - run: curl -fsSL https://moonrepo.dev/install/moon.sh | bash -s -- ${PINS.moon}\n`,
		),
	},
	{
		name: 'вход version у setup-uv',
		file: '.github/workflows/uv.yml',
		broken: workflow(
			'      - uses: astral-sh/setup-uv@v7\n        with:\n          version: 0.1.0\n',
		),
		finding: `toolchain-pin: .github/workflows/uv.yml — uv 0.1.0 instead of ${PINS.uv} (line 6): ${PIN_NOTE}`,
		fixed: workflow(
			`      - uses: astral-sh/setup-uv@v7\n        with:\n          version: ${PINS.uv}\n`,
		),
	},
	{
		name: 'latest у инструмента с пином',
		file: '.github/workflows/bun.yml',
		broken: workflow(
			'      - uses: oven-sh/setup-bun@v2\n        with:\n          bun-version: latest\n',
		),
		finding: `toolchain-pin: .github/workflows/bun.yml — bun latest instead of ${PINS.bun} (line 6): ${PIN_NOTE}`,
		fixed: workflow(
			`      - uses: oven-sh/setup-bun@v2\n        with:\n          bun-version: ${PINS.bun}\n`,
		),
	},
	{
		name: 'образ Playwright',
		file: 'Dockerfile',
		broken: 'FROM mcr.microsoft.com/playwright:v1.0.0-noble\n',
		finding: `toolchain-pin: Dockerfile — mcr.microsoft.com/playwright 1.0.0 instead of ${PLAYWRIGHT} (line 1): the tag of mcr.microsoft.com/playwright follows @playwright/test of catalog dev`,
		fixed: `FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT}-noble\n`,
	},
	{
		name: 'версия foundry',
		file: '.github/workflows/foundry.yml',
		broken: workflow(
			'      - uses: foundry-rs/foundry-toolchain@v1\n        with:\n          version: stable\n',
		),
		finding: `action-input-pin: .github/workflows/foundry.yml — foundry stable instead of v${FOUNDRY} (line 6): the "version" input of foundry-rs/foundry-toolchain follows the canon`,
		fixed: workflow(
			`      - uses: foundry-rs/foundry-toolchain@v1\n        with:\n          version: v${FOUNDRY}\n`,
		),
	},
	{
		name: 'нет minimumReleaseAge',
		file: 'pnpm-workspace.yaml',
		broken: (text) => text.replace(/^minimumReleaseAge: .*\n/m, ''),
		finding: `release-age: pnpm-workspace.yaml:minimumReleaseAge — minimumReleaseAge is not set, the canon requires at least ${AGE} minutes`,
		fixed: { has: `\nminimumReleaseAge: ${AGE}\n` },
	},
	{
		name: 'пакет канона из чужого каталога, записи в нём нет',
		file: 'package.json',
		broken: JSON.stringify({
			name: 'r',
			engines: { node: '>=26.8.1' },
			devDependencies: { typescript: 'catalog:legacy' },
		}),
		finding:
			'catalog-source: package.json:typescript — typescript is declared as "catalog:legacy" instead of "catalog:dev"',
		fixed: null,
	},
];

function synced() {
	const dir = repoDir({ ...BARE, ...catalogRefsFiles(CANON) });
	initRepo(dir, { with: ['libs'] });
	syncDir(dir);
	return dir;
}

test.each(CASES)('приёмка: $name', async (c) => {
	const dir = synced();
	expect(checkDir(dir).code).toBe(0);
	const broken = typeof c.broken === 'function' ? c.broken(read(dir, c.file)) : c.broken;
	await Bun.write(join(dir, c.file), broken);

	const checked = checkDir(dir);
	expect(checked.code).toBe(1);
	expect(findings(checked.err)).toStrictEqual([c.finding]);

	syncDir(dir);
	if (c.fixed === null) {
		// Замены у правила нет: файл прежний, находка остаётся.
		expect(read(dir, c.file)).toBe(broken);
		expect(findings(checkDir(dir).err)).toStrictEqual([c.finding]);
	} else {
		if (typeof c.fixed === 'string') expect(read(dir, c.file)).toBe(c.fixed);
		else expect(read(dir, c.file)).toContain(c.fixed.has);
		expect(checkDir(dir).code).toBe(0);
	}
});

test('приёмка: sync переводит пакет канона из чужого каталога в каталог канона', () => {
	const dir = synced();
	const before = read(dir, 'pnpm-workspace.yaml');
	const version = CANON.catalogs.dev?.typescript ?? '';
	const older = `^${version.split('.')[0]}.0.0`;
	const pkg = (from: string) =>
		`{\n  "name": "r",\n  "engines": { "node": ">=26.8.1" },\n  "devDependencies": { "typescript": "catalog:${from}" }\n}\n`;
	put(dir, 'package.json', pkg('legacy'));
	const legacy = `catalogs:\n  legacy:\n    typescript: ${older}\n`;
	put(dir, 'pnpm-workspace.yaml', before.replace('catalogs:\n', legacy));

	const checked = checkDir(dir);
	expect(checked.code).toBe(1);
	expect(findings(checked.err)).toStrictEqual([
		'catalog-source: package.json:typescript — typescript is declared as "catalog:legacy" instead of "catalog:dev"',
		`catalog-source: catalogs.legacy.typescript — typescript ${older} is also an entry of catalog "legacy": the canon keeps it in "dev"`,
	]);
	expect(syncDir(dir).out).toBe(
		`package.json: typescript catalog:legacy → catalog:dev\ncatalog legacy.typescript: ${older} → —\ncanon applied\n`,
	);
	expect(read(dir, 'package.json')).toBe(pkg('dev'));
	expect(read(dir, 'pnpm-workspace.yaml')).toBe(before);
	expect(checkDir(dir).code).toBe(0);
});

test('приёмка: общий веб-пакет переезжает в libs, в каталогах только то, на что ссылаются', () => {
	const dir = repoDir(BARE);
	initRepo(dir, { with: ['libs'] });
	syncDir(dir);
	const typescript = CANON.catalogs.dev?.typescript ?? '';
	const vite = CANON.catalogs.libs?.vite ?? '';
	const older = `${vite.split('.')[0]}.0.0`;
	const pkg = (from: string) =>
		`{\n  "name": "r",\n  "engines": { "node": ">=26.8.1" },\n  "devDependencies": { "typescript": "catalog:dev", "vite": "catalog:${from}" }\n}\n`;
	put(dir, 'package.json', pkg('build'));
	const own = `catalogs:\n  build:\n    vite: ${older}\n`;
	put(dir, 'pnpm-workspace.yaml', read(dir, 'pnpm-workspace.yaml') + own);

	syncDir(dir);

	expect(read(dir, 'package.json')).toBe(pkg('libs'));
	const workspace = Bun.YAML.parse(read(dir, 'pnpm-workspace.yaml')) as { catalogs: unknown };
	expect(workspace.catalogs).toStrictEqual({ dev: { typescript }, libs: { vite } });
	expect(checkDir(dir).code).toBe(0);
});

// Канон читается для каждого профиля и без каталога libs: параметры правил не требуют того, чего у потребителя нет.
test.each(OWNER_SOURCE.settings.profiles)('канон профиля %s читается без групп', (profile) => {
	expect(() => loadCanon({ profile, with: [], exceptions: [] })).not.toThrow();
});
