import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { ROOT } from '@alxwlw/stack-engine/internal/testkit.ts';
import { packedPaths } from '@alxwlw/stack-engine/internal/testkit-pack.ts';
import { beforeAll, expect, test } from 'bun:test';

// Сторож языка: то, что уезжает пользователю (пакеты npm, reusable workflow, actions) и читается им
// (документы и все workflow репозитория), написано по-английски. Находка — `файл:строка`, исключений нет.
const CYRILLIC = /\p{Script=Cyrillic}/u;

const findings = (file: string, text: string): string[] =>
	text.split('\n').flatMap((line, i) => (CYRILLIC.test(line) ? [`${file}:${i + 1}`] : []));
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

const filesUnder = (dir: string): string[] =>
	readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(ROOT, join(e.parentPath, e.name)));

function guardedFiles(): string[] {
	const packed = ['engine', 'repo-rules', 'oxlint-config', 'tsconfig'].flatMap((pkg) =>
		packedPaths(join(ROOT, 'packages', pkg)).map((p) => `packages/${pkg}/${p}`),
	);
	const workflows = filesUnder('.github/workflows').filter((f) => /\.ya?ml$/.test(f));
	// README пакета приходит и из `npm pack`: без повторов.
	const all = [
		...packed,
		// Уезжают в пакете stack, которого нет среди четырёх `npm pack`.
		'packages/stack/src/cli.mjs',
		'packages/stack/schema.json',
		// В `npm pack` его нет: файл читают в репозитории.
		'packages/stack/CHANGELOG.md',
		...filesUnder('.github/actions'),
		...workflows,
		'README.md',
		'GLOSSARY.md',
		...filesUnder('docs').filter((f) => f.endsWith('.md')),
		...readdirSync(join(ROOT, 'packages')).map((pkg) => `packages/${pkg}/README.md`),
	];
	return [...new Set(all)];
}

// Четыре `npm pack` — по одному на пакет, раз на файл тестов.
let files: string[] = [];
beforeAll(() => {
	files = guardedFiles();
}, 30_000);

// Список не должен молча опустеть: по файлу из каждого источника, все workflow и actions.
test('сторож видит пакеты, вход канона, actions, все workflow и документы', () => {
	for (const want of [
		'packages/engine/src/main.ts',
		'packages/engine/src/start.mjs',
		'packages/repo-rules/package.json',
		'packages/oxlint-config/base.jsonc',
		'packages/tsconfig/package.json',
		'packages/stack/src/cli.mjs',
		'packages/stack/CHANGELOG.md',
		'packages/stack/schema.json',
		'.github/actions/setup/action.yml',
		'.github/actions/sidecar/action.yml',
		'.github/actions/sidecar/lib.mjs',
		'.github/actions/canon-publish/action.yml',
		'.github/workflows/canon-publish.yml',
		'.github/workflows/canon-publish-registry.yml',
		'.github/workflows/canon-rollout.yml',
		'.github/workflows/check.yml',
		'.github/workflows/gates.yml',
		'.github/workflows/sync.yml',
		'.github/workflows/renovate.yml',
		'.github/workflows/renovate-post-sync.yml',
		// Свои workflow репозитория, без workflow_call.
		'.github/workflows/ci.yml',
		'.github/workflows/publish.yml',
		'.github/workflows/renovate-self.yml',
		'.github/workflows/rollout.yml',
		'.github/workflows/site-docs.yml',
		'README.md',
		'GLOSSARY.md',
		'docs/adr/0002-engine-knows-mechanisms-canon-knows-values.md',
		// Его приносит только источник packages/*/README.md: stack не в четырёх `npm pack`.
		'packages/stack/README.md',
	]) {
		expect(files).toContain(want);
	}
	expect(files.filter((f, i) => files.indexOf(f) !== i)).toStrictEqual([]);
});

test('сторож находит кириллицу в дописанной строке копии файла и называет её номер', () => {
	const file = '.github/workflows/gates.yml';
	const text = read(file);
	expect(findings(file, text)).toStrictEqual([]);
	// Файл кончается переводом строки: дописанное встаёт последней строкой копии.
	const last = text.split('\n').length;
	expect(findings(file, `${text}# строка`)).toStrictEqual([`${file}:${last}`]);
});

test('в пакетах, workflow, actions и документах нет кириллицы', () => {
	expect(files.flatMap((file) => findings(file, read(file)))).toStrictEqual([]);
});
