// Договор с каноном владельца в CI: его файлы зовут workflow и actions этого репозитория. Джоб берёт канон на v1
// и гоняет его тесты вызовов против коммита PR; сломанный договор краснеет здесь, а не у потребителей после переноса v1.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';

const ci = parseYaml(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
	on: Record<string, unknown>;
	jobs: Record<string, unknown>;
};

test('ci.yml идёт на каждом pull request, без фильтров', () => {
	expect(Object.hasOwn(ci.on, 'pull_request')).toBe(true);
	expect(ci.on.pull_request).toBeNull();
});

// Весь джоб целиком: порядок чекаутов (чекаут в корень очищает каталог), отсутствие if и continue-on-error и есть
// договор. Канон ставится в корень, этот коммит — в .product.
test('джоб canon-contract: канон на v1 в корне, этот коммит в .product, тесты вызовов канона', () => {
	expect(ci.jobs['canon-contract']).toStrictEqual({
		'runs-on': "${{ vars.RUNNER_LABEL || 'ubuntu-latest' }}",
		'timeout-minutes': 15,
		steps: [
			{
				uses: 'actions/checkout@v7',
				with: { repository: 'alxwlw/canon', ref: 'v1', 'persist-credentials': false },
			},
			{ uses: 'actions/checkout@v7', with: { path: '.product', 'persist-credentials': false } },
			{ uses: './.product/.github/actions/setup' },
			{
				run: 'bun test tests/product-calls.test.ts tests/product-history.test.ts',
				env: { STACK_PRODUCT_DIR: '${{ github.workspace }}/.product' },
			},
		],
	});
});
