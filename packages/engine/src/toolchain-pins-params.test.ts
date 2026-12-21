import { expect, test } from 'bun:test';

import { readCanonSource } from './canon.ts';
import { checkRules } from './rule-settings.ts';
import { repoDir, testCanon, testRepo } from './testkit.ts';
import { renderedDrift } from './testkit-pins.ts';
import { TEST_PACKAGE_JSON, TEST_SETTINGS } from './testkit-sources.ts';
import { planToolchainPins } from './toolchain-pins-rule.ts';

const SITE = { kind: 'package-literal', tool: 'moon', package: '@moonrepo/cli' } as const;

const FULL = {
	latest: true,
	sites: [
		SITE,
		{ kind: 'action-input', tool: 'uv', action: 'astral-sh/setup-uv', input: 'version' },
		{ kind: 'installer', tool: 'moon', url: 'https://moonrepo.dev/install/moon.sh' },
	],
	images: [
		{
			image: 'mcr.microsoft.com/playwright',
			tagPrefix: 'v',
			catalog: 'dev',
			package: '@playwright/test',
		},
		{ image: 'registry.example:5000/team/ui', catalog: 'dev', package: '@playwright/test' },
	],
} as const;

const check = (params: unknown) => checkRules({ 'toolchain-pin': params });

test('toolchain-pin: {} проходит проверку как {}', () => {
	expect(check({})).toStrictEqual({ 'toolchain-pin': {} });
});

test('toolchain-pin: полные параметры проходят, tagPrefix по умолчанию — пустая строка', () => {
	const out = check(FULL)['toolchain-pin'];
	expect(out).toStrictEqual({
		...FULL,
		images: [FULL.images[0], { ...FULL.images[1], tagPrefix: '' }],
	});
});

const AT = 'rules.toolchain-pin';
const withSite = (site: unknown) => ({ sites: [SITE, site] });

test.each([
	['лишний ключ верхнего уровня', { other: 1 }, AT],
	['latest не булево', { latest: 'yes' }, `${AT}.latest`],
	['sites — объект', { sites: {} }, `${AT}.sites`],
	['images — объект', { images: {} }, `${AT}.images`],
	['у места нет kind', { sites: [{ tool: 'moon', package: 'a' }] }, `${AT}.sites[0].kind`],
	['kind вне списка', { sites: [{ kind: 'docker', tool: 'moon' }] }, `${AT}.sites[0].kind`],
	['url у package-literal', { sites: [{ ...SITE, url: 'https://x' }] }, `${AT}.sites[0]`],
	[
		'пустой tool',
		withSite({ kind: 'installer', tool: '', url: 'https://x' }),
		`${AT}.sites[1].tool`,
	],
	[
		'tool с пробелом',
		withSite({ kind: 'installer', tool: 'mo on', url: 'https://x' }),
		`${AT}.sites[1].tool`,
	],
	[
		'package не имя пакета',
		{ sites: [{ ...SITE, package: 'Bad Name' }] },
		`${AT}.sites[0].package`,
	],
	[
		'action со ссылкой',
		{
			sites: [
				{ kind: 'action-input', tool: 'uv', action: 'astral-sh/setup-uv@v1', input: 'version' },
			],
		},
		`${AT}.sites[0].action`,
	],
	[
		'input с пробелом',
		{ sites: [{ kind: 'action-input', tool: 'uv', action: 'a/b', input: 'a b' }] },
		`${AT}.sites[0].input`,
	],
	[
		'url не https',
		{ sites: [{ kind: 'installer', tool: 'moon', url: 'http://x' }] },
		`${AT}.sites[0].url`,
	],
	['образ с тегом', { images: [{ ...FULL.images[0], image: 'img:v1' }] }, `${AT}.images[0].image`],
	[
		'образ с дайджестом',
		{ images: [{ ...FULL.images[0], image: 'img@sha256:00' }] },
		`${AT}.images[0].image`,
	],
	[
		'у образа нет catalog',
		{ images: [{ image: 'img', package: '@playwright/test' }] },
		`${AT}.images[0].catalog`,
	],
	[
		'tagPrefix с пробелом',
		{ images: [{ ...FULL.images[0], tagPrefix: 'v 1' }] },
		`${AT}.images[0].tagPrefix`,
	],
])('toolchain-pin: неверные параметры (%s) — ошибка с путём', (_name, params, path) => {
	expect(() => check(params)).toThrow(`"${path}`);
});

const PINS = 'bun = "1.4.5"\nuv = "0.14.0"\n';

// canon/ на диске: настройки с одним правилом, .prototools и catalogs.json.
function readWith(params: object, prototools: string, catalogs: object) {
	const dir = repoDir({
		'settings.json': JSON.stringify({
			...TEST_SETTINGS,
			groups: [],
			rules: { 'toolchain-pin': params },
		}),
		'manifest.json': JSON.stringify({
			files: [{ src: 'files/p', dest: '.prototools', appliesTo: TEST_SETTINGS.profiles }],
		}),
		'catalogs.json': JSON.stringify(catalogs),
		'files/p': prototools,
	});
	return readCanonSource({ dir, manifest: TEST_PACKAGE_JSON });
}

test('чтение канона: инструмент места без пина в .prototools — ошибка с его именем', () => {
	const params = { sites: [SITE] };
	expect(() => readWith(params, PINS, { dev: {} })).toThrow('needs the "moon" pin');
	expect(() => readWith(params, `${PINS}moon = "2.6.10"\n`, { dev: {} })).not.toThrow();
});

test('чтение канона: образ, чья запись не лежит в каталоге канона, — ошибка', () => {
	const params = { images: [FULL.images[0]] };
	const missing = 'follows "@playwright/test" of catalog "dev"';
	expect(() => readWith(params, PINS, {})).toThrow(missing);
	expect(() => readWith(params, PINS, { dev: {} })).toThrow(missing);
	expect(() => readWith(params, PINS, { dev: { '@playwright/test': '1.66.1' } })).not.toThrow();
});

test('чтение канона: группа и запись образа ищутся без цепочки прототипов', () => {
	const params = { images: [{ image: 'i', catalog: 'constructor', package: 'name' }] };
	expect(() => readWith(params, PINS, { dev: {} })).toThrow('does not hold');
	const entry = { images: [{ image: 'i', catalog: 'dev', package: 'constructor' }] };
	expect(() => readWith(entry, PINS, { dev: {} })).toThrow('does not hold');
});

test('{} даёт прежние находки: новые места не читаются', () => {
	const canon = testCanon({
		pins: { bun: '1.4.5', moon: '2.6.10', uv: '0.14.0' },
		catalogs: { dev: { '@playwright/test': '1.66.1' } },
	});
	const docker = [
		'FROM oven/bun:1.4.2-alpine',
		'RUN npm install -g @moonrepo/cli@2.6.1',
		'FROM mcr.microsoft.com/playwright:v1.65.2-noble',
		'',
	].join('\n');
	const workflow = [
		'jobs:',
		'  a:',
		'    steps:',
		'      - uses: oven-sh/setup-bun@v2',
		'        with:',
		'          bun-version: latest',
		'      - uses: astral-sh/setup-uv@v10.4.2',
		"        with:\n          version: '0.13.9'",
		'      - run: curl -fsSL https://moonrepo.dev/install/moon.sh | bash -s -- 2.6.5',
		'',
	].join('\n');
	const repo = testRepo(canon, {
		'apps/api/Dockerfile': docker,
		'.github/workflows/ci.yml': workflow,
	});
	const found = planToolchainPins(repo, canon, {}, []);
	expect(found.map(({ change: _change, ...rest }) => rest)).toStrictEqual([
		{
			code: 'toolchain-pin',
			target: 'apps/api/Dockerfile',
			file: 'apps/api/Dockerfile',
			message: 'bun 1.4.2 instead of 1.4.5 (line 1): pin copies follow .prototools',
			fix: 'apps/api/Dockerfile: bun 1.4.2 → 1.4.5',
		},
	]);
	expect(found[0] && renderedDrift('apps/api/Dockerfile', docker, found[0])).toBe(
		docker.replace('1.4.2', '1.4.5'),
	);
});
