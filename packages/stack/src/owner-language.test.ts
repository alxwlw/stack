import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT } from '@alxwlw/stack-engine/internal/testkit.ts';
import { cyrillicLines as findings } from '@alxwlw/stack-engine/internal/testkit-language.ts';
import { packedPaths, PRODUCT_DIRS } from '@alxwlw/stack-engine/internal/testkit-pack.ts';
import { beforeAll, expect, test } from 'bun:test';

// Сторож языка пакетов канона: то, что уезжает пользователю в них и читается им, написано по-английски.
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

function guardedFiles(): string[] {
	const packed = ['oxlint-config', 'tsconfig'].flatMap((pkg) =>
		packedPaths(join(ROOT, 'packages', pkg)).map((p) => `packages/${pkg}/${p}`),
	);
	// Пакет stack берётся не из `npm pack`: CHANGELOG.md в архиве нет, а читают его в репозитории.
	// README всех пакетов канона: каждый пакет, кроме пакетов продукта. README пакета приходит и из `npm pack`.
	const readmes = readdirSync(join(ROOT, 'packages'))
		.filter((pkg) => !PRODUCT_DIRS.includes(pkg))
		.map((pkg) => `packages/${pkg}/README.md`);
	const all = [
		...packed,
		'packages/stack/src/cli.mjs',
		'packages/stack/schema.json',
		'packages/stack/CHANGELOG.md',
		...readmes,
	];
	return [...new Set(all)];
}

let files: string[] = [];
beforeAll(() => {
	files = guardedFiles();
}, 30_000);

// Список не должен молча опустеть: по файлу из каждого источника.
test('сторож видит пакеты, вход канона, actions, все workflow и документы', () => {
	for (const want of [
		'packages/oxlint-config/base.jsonc',
		'packages/tsconfig/package.json',
		'packages/stack/src/cli.mjs',
		'packages/stack/CHANGELOG.md',
		'packages/stack/schema.json',
		'packages/stack/README.md',
	]) {
		expect(files).toContain(want);
	}
	expect(files.filter((f, i) => files.indexOf(f) !== i)).toStrictEqual([]);
});

test('в пакетах, workflow, actions и документах нет кириллицы', () => {
	expect(files.flatMap((file) => findings(file, read(file)))).toStrictEqual([]);
});
