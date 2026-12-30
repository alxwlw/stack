import { expect, test } from 'bun:test';

import { checkRules } from './rule-settings.ts';

const AT = 'rules.toolchain-pin';
const check = (params: unknown) => checkRules({ 'toolchain-pin': params });

const PKG = { kind: 'package-literal', tool: 'a', package: '@scope/cli' } as const;
const INST = { kind: 'installer', tool: 'a', url: 'https://example.test/install.sh' } as const;
const ACT = { kind: 'action-input', tool: 'a', action: 'owner/setup', input: 'version' } as const;
const IMG = { image: 'registry.example/ui', catalog: 'dev', package: '@scope/e2e' } as const;

test.each([
	['package-literal with the same package', [PKG, { ...PKG, tool: 'b' }]],
	['installer with the same url', [INST, { ...INST, tool: 'b' }]],
	['action-input with the same action and input', [ACT, { ...ACT, tool: 'b' }]],
	['a non-adjacent repeat: another site between them', [PKG, INST, { ...PKG }]],
])('toolchain-pin: a repeated site (%s) is a canon error on the second element', (_name, sites) => {
	const index = sites.length - 1;
	expect(() => check({ sites })).toThrow(`"${AT}.sites[${index}]" repeats "${AT}.sites[0]"`);
});

test('toolchain-pin: two images with the same image are a canon error on the second element', () => {
	const images = [IMG, { ...IMG, tagPrefix: 'v', package: '@scope/other' }];
	expect(() => check({ images })).toThrow(`"${AT}.images[1]" repeats "${AT}.images[0]"`);
});

test('toolchain-pin: different inputs of one action, different urls, packages and images are allowed', () => {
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

test('toolchain-pin: a site that repeats a built-in one and the image of a built-in tool are not rejected', () => {
	const params = {
		sites: [
			{ kind: 'package-literal', tool: 'pnpm', package: 'pnpm' },
			{ kind: 'action-input', tool: 'bun', action: 'oven-sh/setup-bun', input: 'bun-version' },
		],
		images: [{ image: 'oven/bun', catalog: 'dev', package: 'bun' }],
	};
	expect(() => check(params)).not.toThrow();
});
