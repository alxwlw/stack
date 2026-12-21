import { expect, test } from 'bun:test';

import { checkRules } from './rule-settings.ts';

const AT = 'rules.toolchain-pin';
const check = (params: unknown) => checkRules({ 'toolchain-pin': params });

const PKG = { kind: 'package-literal', tool: 'a', package: '@scope/cli' } as const;
const INST = { kind: 'installer', tool: 'a', url: 'https://example.test/install.sh' } as const;
const ACT = { kind: 'action-input', tool: 'a', action: 'owner/setup', input: 'version' } as const;
const IMG = { image: 'registry.example/ui', catalog: 'dev', package: '@scope/e2e' } as const;

test.each([
	['package-literal с тем же package', [PKG, { ...PKG, tool: 'b' }]],
	['installer с тем же url', [INST, { ...INST, tool: 'b' }]],
	['action-input с тем же action и input', [ACT, { ...ACT, tool: 'b' }]],
	['повтор не рядом: между ними другое место', [PKG, INST, { ...PKG }]],
])('toolchain-pin: повтор места (%s) — ошибка канона на втором элементе', (_name, sites) => {
	const index = sites.length - 1;
	expect(() => check({ sites })).toThrow(`"${AT}.sites[${index}]" repeats "${AT}.sites[0]"`);
});

test('toolchain-pin: два образа с одним image — ошибка канона на втором элементе', () => {
	const images = [IMG, { ...IMG, tagPrefix: 'v', package: '@scope/other' }];
	expect(() => check({ images })).toThrow(`"${AT}.images[1]" repeats "${AT}.images[0]"`);
});

test('toolchain-pin: разные input у одного action, разные url, разные package и разные образы допустимы', () => {
	const params = {
		sites: [
			ACT,
			{ ...ACT, input: 'other' },
			{ ...ACT, action: 'owner/setup-other' },
			PKG,
			{ ...PKG, package: '@scope/cli-two' },
			INST,
			{ ...INST, url: 'https://example.test/other.sh' },
			{ ...INST, url: 'https://example.test/install.sh?v=2' },
		],
		images: [IMG, { ...IMG, image: 'registry.example/other' }],
	};
	expect(check(params)['toolchain-pin']).toStrictEqual({
		...params,
		images: params.images.map((img) => ({ ...img, tagPrefix: '' })),
	});
});

test('toolchain-pin: место, повторяющее встроенное, и образ встроенного инструмента не отвергаются', () => {
	const params = {
		sites: [
			{ kind: 'package-literal', tool: 'pnpm', package: 'pnpm' },
			{ kind: 'action-input', tool: 'bun', action: 'oven-sh/setup-bun', input: 'bun-version' },
		],
		images: [{ image: 'oven/bun', catalog: 'dev', package: 'bun' }],
	};
	expect(() => check(params)).not.toThrow();
});
