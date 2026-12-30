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

test('toolchain-pin: {} passes the check as {}', () => {
	expect(check({})).toStrictEqual({ 'toolchain-pin': {} });
});

test('toolchain-pin: full parameters pass, tagPrefix defaults to an empty string', () => {
	const out = check(FULL)['toolchain-pin'];
	expect(out).toStrictEqual({
		...FULL,
		images: [FULL.images[0], { ...FULL.images[1], tagPrefix: '' }],
	});
});

const AT = 'rules.toolchain-pin';
const withSite = (site: unknown) => ({ sites: [SITE, site] });

test.each([
	['an extra top-level key', { other: 1 }, AT],
	['latest is not a boolean', { latest: 'yes' }, `${AT}.latest`],
	['sites is an object', { sites: {} }, `${AT}.sites`],
	['images is an object', { images: {} }, `${AT}.images`],
	['a site without kind', { sites: [{ tool: 'moon', package: 'a' }] }, `${AT}.sites[0].kind`],
	['kind not in the list', { sites: [{ kind: 'docker', tool: 'moon' }] }, `${AT}.sites[0].kind`],
	['url on a package-literal', { sites: [{ ...SITE, url: 'https://x' }] }, `${AT}.sites[0]`],
	[
		'empty tool',
		withSite({ kind: 'installer', tool: '', url: 'https://x' }),
		`${AT}.sites[1].tool`,
	],
	[
		'tool with a space',
		withSite({ kind: 'installer', tool: 'mo on', url: 'https://x' }),
		`${AT}.sites[1].tool`,
	],
	[
		'package is not a package name',
		{ sites: [{ ...SITE, package: 'Bad Name' }] },
		`${AT}.sites[0].package`,
	],
	[
		'action with a ref',
		{
			sites: [
				{ kind: 'action-input', tool: 'uv', action: 'astral-sh/setup-uv@v1', input: 'version' },
			],
		},
		`${AT}.sites[0].action`,
	],
	[
		'input with a space',
		{ sites: [{ kind: 'action-input', tool: 'uv', action: 'a/b', input: 'a b' }] },
		`${AT}.sites[0].input`,
	],
	[
		'url is not https',
		{ sites: [{ kind: 'installer', tool: 'moon', url: 'http://x' }] },
		`${AT}.sites[0].url`,
	],
	[
		'image with a tag',
		{ images: [{ ...FULL.images[0], image: 'img:v1' }] },
		`${AT}.images[0].image`,
	],
	[
		'image with a digest',
		{ images: [{ ...FULL.images[0], image: 'img@sha256:00' }] },
		`${AT}.images[0].image`,
	],
	[
		'an image without catalog',
		{ images: [{ image: 'img', package: '@playwright/test' }] },
		`${AT}.images[0].catalog`,
	],
	[
		'tagPrefix with a space',
		{ images: [{ ...FULL.images[0], tagPrefix: 'v 1' }] },
		`${AT}.images[0].tagPrefix`,
	],
])('toolchain-pin: invalid parameters (%s) are an error with the path', (_name, params, path) => {
	expect(() => check(params)).toThrow(`"${path}`);
});

const PINS = 'bun = "1.4.5"\nuv = "0.14.0"\n';

// canon/ on disk: settings with one rule, .prototools and catalogs.json.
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

test('reading the canon: a site tool without a pin in .prototools is an error with its name', () => {
	const params = { sites: [SITE] };
	expect(() => readWith(params, PINS, { dev: {} })).toThrow('needs the "moon" pin');
	expect(() => readWith(params, `${PINS}moon = "2.6.10"\n`, { dev: {} })).not.toThrow();
});

test('reading the canon: an image whose entry is not in the canon catalog is an error', () => {
	const params = { images: [FULL.images[0]] };
	const missing = 'follows "@playwright/test" of catalog "dev"';
	expect(() => readWith(params, PINS, {})).toThrow(missing);
	expect(() => readWith(params, PINS, { dev: {} })).toThrow(missing);
	expect(() => readWith(params, PINS, { dev: { '@playwright/test': '1.66.1' } })).not.toThrow();
});

test('reading the canon: the group and the entry of an image are looked up without the prototype chain', () => {
	const params = { images: [{ image: 'i', catalog: 'constructor', package: 'name' }] };
	expect(() => readWith(params, PINS, { dev: {} })).toThrow('does not hold');
	const entry = { images: [{ image: 'i', catalog: 'dev', package: 'constructor' }] };
	expect(() => readWith(entry, PINS, { dev: {} })).toThrow('does not hold');
});

test('{} gives the earlier findings: new sites are not read', () => {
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
