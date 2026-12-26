import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { beforeAll, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../../engine/src/testkit.ts';
import { packedPaths } from './testkit-owner-pack.ts';

// Сторож языка: то, что уезжает пользователю (пакеты npm, reusable workflow, actions) и читается им
// (документы), написано по-английски. Находка — `файл:строка`, исключений нет.
const CYRILLIC = /\p{Script=Cyrillic}/u;

const findings = (file: string, text: string): string[] =>
	text.split('\n').flatMap((line, i) => (CYRILLIC.test(line) ? [`${file}:${i + 1}`] : []));
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

const filesUnder = (dir: string): string[] =>
	readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(ROOT, join(e.parentPath, e.name)));

// Reusable — тот, у кого в `on` есть workflow_call: ключом, строкой или элементом списка.
const callsWorkflow = (on: unknown): boolean => {
	if (typeof on === 'string') return on === 'workflow_call';
	if (Array.isArray(on)) return on.includes('workflow_call');
	return typeof on === 'object' && on !== null && 'workflow_call' in on;
};
const isReusable = (file: string): boolean =>
	callsWorkflow((parseYaml(read(file)) as { on?: unknown }).on);

function guardedFiles(): string[] {
	const packed = ['engine', 'repo-rules', 'oxlint-config', 'tsconfig'].flatMap((pkg) =>
		packedPaths(pkg).map((p) => `packages/${pkg}/${p}`),
	);
	const workflows = filesUnder('.github/workflows').filter((f) => /\.ya?ml$/.test(f));
	// README пакета приходит и из `npm pack`: без повторов.
	const all = [
		...packed,
		'packages/stack/src/cli.mjs',
		// Уезжают в пакете stack, которого нет среди четырёх `npm pack`.
		'packages/stack/CHANGELOG.md',
		'packages/stack/schema.json',
		...filesUnder('.github/actions'),
		...workflows.filter(isReusable),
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

// Список не должен молча опустеть: по файлу из каждого источника и все reusable workflow и actions.
test('сторож видит пакеты, вход канона, actions, reusable workflow и документы', () => {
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
		'README.md',
		'GLOSSARY.md',
		'docs/adr/0002-engine-knows-mechanisms-canon-knows-values.md',
		// Его приносит только источник packages/*/README.md: stack не в четырёх `npm pack`.
		'packages/stack/README.md',
	]) {
		expect(files).toContain(want);
	}
	// Свои workflow репозитория без workflow_call остаются по-русски и под сторожа не попадают.
	expect(files).not.toContain('.github/workflows/ci.yml');
	expect(files.filter((f, i) => files.indexOf(f) !== i)).toStrictEqual([]);
});

test.each<[string, unknown]>([
	['ключом', { workflow_call: null, push: null }],
	['строкой', 'workflow_call'],
	['элементом списка', ['push', 'workflow_call']],
])('reusable workflow узнаётся по `on`: workflow_call %s', (_name, on) => {
	expect(callsWorkflow(on)).toBe(true);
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
