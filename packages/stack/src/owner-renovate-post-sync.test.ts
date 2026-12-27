import type { Profile } from '@alxwlw/stack-engine/internal/config.ts';
import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { canonFile, loadCanon } from './testkit-owner.ts';

// Канон-файл группы renovate-post-sync: вызов reusable workflow из репозитория потребителя.
const DEST = '.github/workflows/renovate-post-sync.yml';

describe('канон-файл', () => {
	const dests = (profile: Profile, groups: string[]): string[] =>
		loadCanon({ profile, with: groups, exceptions: [] }).files.map((f) => f.dest);

	test('приходит с группой в node и contracts, в infra и без группы его нет', () => {
		for (const profile of ['node', 'contracts'] as const) {
			expect(dests(profile, ['renovate-post-sync'])).toContain(DEST);
			expect(dests(profile, [])).not.toContain(DEST);
		}
		expect(dests('infra', ['renovate-post-sync'])).not.toContain(DEST);
	});

	test('срабатывает только на push в renovate/** и передаёт секреты Renovate', () => {
		const wf = parseYaml(canonFile(DEST)) as {
			on: unknown;
			jobs: { 'post-sync': { uses: string; with: unknown; secrets: unknown } };
		};
		expect(wf.on).toStrictEqual({ push: { branches: ['renovate/**'] } });
		expect(wf.jobs['post-sync']).toStrictEqual({
			uses: 'alxwlw/stack/.github/workflows/renovate-post-sync.yml@v1',
			with: { registry: "${{ vars.STACK_REGISTRY || '' }}" },
			secrets: {
				'app-id': '${{ secrets.RENOVATE_APP_ID }}',
				'app-private-key': '${{ secrets.RENOVATE_APP_PRIVATE_KEY }}',
				'registry-token': '${{ secrets.STACK_REGISTRY_TOKEN }}',
			},
		});
	});
});

describe('канон-файл и форматтеры потребителя', () => {
	test('вне комментариев и выражений нет одинарных кавычек', () => {
		// Форматтер с двойными кавычками переписал бы такую строку, и файл разошёлся бы с каноном.
		const yaml = canonFile(DEST)
			.split('\n')
			.filter((line) => !/^\s*#/.test(line))
			.join('\n')
			.replaceAll(/\$\{\{.*?\}\}/g, '');
		expect(yaml).toContain('branches: [renovate/**]');
		expect(yaml).not.toContain("'");
	});
});
