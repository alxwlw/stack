import { canonFor } from '@alxwlw/stack-engine/internal/canon.ts';
import type { StackConfig } from '@alxwlw/stack-engine/internal/config.ts';
import { expect, test } from 'bun:test';

import { OWNER_SOURCE } from './testkit-owner.ts';

const cfg = (profile: StackConfig['profile'] = 'node'): StackConfig => ({
	profile,
	with: [],
	exceptions: [],
});

test('канон владельца включает engines-node и package-manager: node и pnpm у него есть в каждом профиле', () => {
	expect(Object.keys(OWNER_SOURCE.settings.rules)).toEqual(
		expect.arrayContaining(['engines-node', 'package-manager']),
	);
	for (const profile of OWNER_SOURCE.settings.profiles) {
		const { pins } = canonFor(OWNER_SOURCE, cfg(profile));
		expect(pins.node).toMatch(/^\d+\.\d+\.\d+$/);
		expect(pins.pnpm).toMatch(/^\d+\.\d+\.\d+$/);
	}
});
