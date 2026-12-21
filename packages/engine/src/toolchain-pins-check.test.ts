import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { checkRepo, syncRepo } from './check.ts';
import { repoDir, testCanon } from './testkit.ts';
import { TEST_SETTINGS } from './testkit-sources.ts';

const WORKFLOW = [
	'jobs:',
	'  a:',
	'    steps:',
	'      - uses: oven-sh/setup-bun@v2',
	'        with:',
	'          bun-version: latest',
	'',
].join('\n');

const canonWith = (params: Record<string, unknown>) =>
	testCanon({
		pins: { node: '25.4.1', pnpm: '10.99.0', bun: '1.4.5' },
		settings: { ...TEST_SETTINGS, rules: { 'toolchain-pin': params } },
	});

test('checkRepo и syncRepo передают правилу параметры канона: latest из настроек даёт находку и запись пина', () => {
	const files = { '.github/workflows/ci.yml': WORKFLOW };
	const on = canonWith({ latest: true });
	const found = checkRepo(repoDir(files), on, []).findings;
	expect(found.map((f) => f.code)).toStrictEqual(['toolchain-pin']);
	expect(found.map((f) => f.target)).toStrictEqual(['.github/workflows/ci.yml']);

	const dir = repoDir(files);
	expect(syncRepo(dir, on, []).applied.map((d) => d.code)).toStrictEqual(['toolchain-pin']);
	expect(readFileSync(join(dir, '.github/workflows/ci.yml'), 'utf8')).toBe(
		WORKFLOW.replace('latest', '1.4.5'),
	);

	// Без параметра `latest` — не копия: находок нет.
	expect(checkRepo(repoDir(files), canonWith({}), []).findings).toStrictEqual([]);
});
