import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { beforeAll, expect, test } from 'bun:test';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { cyrillicLines as findings } from '../packages/engine/src/testkit-language.ts';
import { packedPaths, PRODUCT_DIRS } from '../packages/engine/src/testkit-pack.ts';

// Language guard: what ships to the user (npm packages, reusable workflows, actions) and is read by them
// (documents and all workflows of the repository) is written in English. A finding is `file:line`, there are no exceptions. What
// ships in canon packages is checked by the canon's test.
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

const filesUnder = (dir: string): string[] =>
	readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => relative(ROOT, join(e.parentPath, e.name)));

function guardedFiles(): string[] {
	const packed = PRODUCT_DIRS.flatMap((pkg) =>
		packedPaths(join(ROOT, 'packages', pkg)).map((p) => `packages/${pkg}/${p}`),
	);
	const workflows = filesUnder('.github/workflows').filter((f) => /\.ya?ml$/.test(f));
	// A package README comes from `npm pack` too: no repeats.
	const all = [
		...packed,
		...filesUnder('.github/actions'),
		...workflows,
		'README.md',
		'GLOSSARY.md',
		...filesUnder('docs').filter((f) => f.endsWith('.md')),
		...PRODUCT_DIRS.map((pkg) => `packages/${pkg}/README.md`),
	];
	return [...new Set(all)];
}

// One `npm pack` per package, once per test file.
let files: string[] = [];
beforeAll(() => {
	files = guardedFiles();
}, 30_000);

// The list must not go silently empty: a file from each source, all workflows and actions.
test('the guard sees the packages, the canon entry, actions, all workflows and documents', () => {
	for (const want of [
		'packages/engine/src/main.ts',
		'packages/engine/src/start.mjs',
		'packages/repo-rules/package.json',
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
		// Own workflows of the repository, without workflow_call.
		'.github/workflows/ci.yml',
		'.github/workflows/publish.yml',
		'.github/workflows/renovate-self.yml',
		'.github/workflows/site-docs.yml',
		'README.md',
		'GLOSSARY.md',
		'docs/adr/0002-engine-knows-mechanisms-canon-knows-values.md',
	]) {
		expect(files).toContain(want);
	}
	expect(files.filter((f, i) => files.indexOf(f) !== i)).toStrictEqual([]);
});

test('the guard finds Cyrillic in a line appended to a copy of a file and names its number', () => {
	const file = '.github/workflows/gates.yml';
	const text = read(file);
	expect(findings(file, text)).toStrictEqual([]);
	// The file ends with a line break: what is appended becomes the last line of the copy.
	const last = text.split('\n').length;
	expect(findings(file, `${text}# \u0441\u0442\u0440\u043e\u043a\u0430`)).toStrictEqual([
		`${file}:${last}`,
	]);
});

test('there is no Cyrillic in packages, workflows, actions and documents', () => {
	expect(files.flatMap((file) => findings(file, read(file)))).toStrictEqual([]);
});
