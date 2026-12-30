import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { cyrillicLines as findings } from '../packages/engine/src/testkit-language.ts';

// Language guard: every file tracked by git is written in English, with no exceptions: code, tests, documents,
// workflows and configs. A finding is `file:line`; a test that needs Cyrillic itself writes it as a `\u` escape.
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

// `-z`: a name with a non-ASCII character arrives as it is, not quoted. The list comes from the index, so a file
// deleted from disk and not yet committed is still in it: there is nothing to read, and it is skipped.
const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
	.split('\0')
	.filter((f) => f.length > 0);
const onDisk = files.filter((f) => existsSync(join(ROOT, f)));

// The list must not go silently empty: a file from each source, all workflows and actions.
test('the guard sees the packages, actions, all workflows, documents, tests and configs', () => {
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
		'packages/engine/src/acme.test.ts',
		'tests/language.test.ts',
		'scripts/publish-guard.test.ts',
		'renovate.json5',
		'.prototools',
		'packages/engine/CHANGELOG.md',
	]) {
		expect(onDisk).toContain(want);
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

test('no tracked file holds Cyrillic', () => {
	expect(onDisk.flatMap((file) => findings(file, read(file)))).toStrictEqual([]);
});
