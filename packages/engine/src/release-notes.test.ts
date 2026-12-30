// The text of a GitHub Release: the section of one version from the changelog of every published package, on
// temporary trees. The changelogs of this repository are read in tests/release.test.ts.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { changelogSection, releaseNotes } from './release-notes.ts';

const ENGINE = `# @acme/engine

## 1.30.0

### Minor Changes

- d824f56: A new command.
  ## not a heading: changesets indent the text of a change
- 1111111: A second one.

### Patch Changes

- @acme/rules@1.30.0

## 1.3.0

### Patch Changes

- @acme/rules@1.3.0

## 1.3.0-rc.1

- 2222222: A candidate.
`;
const QUIET = '# @acme/rules\n\n## 1.30.0\n\nNo changes in this release.\n';

const ENGINE_130 =
	'## @acme/engine\n\n### Minor Changes\n\n- d824f56: A new command.\n  ## not a heading: changesets indent the text of a change\n- 1111111: A second one.\n\n### Patch Changes\n\n- @acme/rules@1.30.0';

/** `packages/<dir>` with a manifest, and with a CHANGELOG.md when the text is given. */
function tree(packages: Record<string, { changelog?: string; private?: true }>): string {
	const root = mkdtempSync(join(tmpdir(), 'stack-release-notes-'));
	for (const [dir, { changelog, private: hidden }] of Object.entries(packages)) {
		const manifest = join(root, 'packages', dir, 'package.json');
		mkdirSync(dirname(manifest), { recursive: true });
		writeFileSync(
			manifest,
			JSON.stringify({ name: `@acme/${dir}`, version: '1.30.0', private: hidden }),
		);
		if (changelog !== undefined) {
			writeFileSync(join(root, 'packages', dir, 'CHANGELOG.md'), changelog);
		}
	}
	return root;
}

const nothingAbout = /no changelog of packages\/\* says anything about 1\.30\.0/;

describe('changelogSection', () => {
	test('the body between the heading of the version and the next one, without blank edges', () => {
		expect(changelogSection(ENGINE, '1.3.0')).toBe('### Patch Changes\n\n- @acme/rules@1.3.0');
		expect(changelogSection(ENGINE, '1.3.0-rc.1')).toBe('- 2222222: A candidate.');
	});

	test('a version the changelog has no heading for is undefined, an empty section is not', () => {
		expect(changelogSection(ENGINE, '1.3')).toBeUndefined();
		expect(changelogSection('## 1.30.0\n\n## 1.3.0\n\n- 3333333: Old.\n', '1.30.0')).toBe('');
	});
});

describe('releaseNotes', () => {
	test.each([['v1.30.0'], ['1.30.0']])(
		'%s: a package without changes is not named, a neighbouring version is left out',
		(tag) => {
			const root = tree({ engine: { changelog: ENGINE }, rules: { changelog: QUIET } });
			expect(releaseNotes(root, tag)).toBe(ENGINE_130);
		},
	);

	test('two packages with changes: in the order of their directories, a blank line between', () => {
		const rules =
			'# @acme/rules\n\n## 1.30.0\n\n### Patch Changes\n\n- 4444444: A rule.\n- Updated dependencies [4cebd40]\n  - @acme/x@1.30.0\n';
		const root = tree({ rules: { changelog: rules }, engine: { changelog: ENGINE } });
		expect(releaseNotes(root, 'v1.30.0')).toBe(
			`${ENGINE_130}\n\n## @acme/rules\n\n### Patch Changes\n\n- 4444444: A rule.\n- Updated dependencies [4cebd40]\n  - @acme/x@1.30.0`,
		);
	});

	test.each<[string, string]>([
		['no changes', 'No changes in this release.'],
		['a dependency bump', '### Patch Changes\n\n- @acme/rules@1.30.0'],
		['an unscoped dependency of a candidate', '### Major Changes\n\n- rules@2.0.0-rc.1'],
		[
			'updated dependencies',
			'### Patch Changes\n\n- Updated dependencies [4cebd40]\n- Updated dependencies [6fff5fa]\n  - @acme/rules@1.30.0',
		],
		['headings only', '### Minor Changes\n\n### Patch Changes'],
		['nothing', ''],
	])('a section with %s is empty', (_name, body) => {
		const root = tree({ engine: { changelog: `# @acme/engine\n\n## 1.30.0\n\n${body}\n` } });
		expect(() => releaseNotes(root, 'v1.30.0')).toThrow(nothingAbout);
	});

	test.each([
		['a change that names a version', '- 5555555: Needs @acme/rules@1.30.0'],
		['a change under a dependency line', '- @acme/rules@1.30.0 is needed now'],
		['a line of prose', 'No changes in this release. Except one.'],
		['a heading of its own', '### Notes'],
	])('a section with %s is not empty', (_name, body) => {
		const root = tree({ engine: { changelog: `## 1.30.0\n\n${body}\n` } });
		expect(releaseNotes(root, 'v1.30.0')).toBe(`## @acme/engine\n\n${body}`);
	});

	test('a version does not take the section of a version it begins', () => {
		const changelog = '## 1.30.0\n\n- 1111111: New.\n\n## 1.3.0-rc.1\n\n- 2222222: A candidate.\n';
		const root = tree({ engine: { changelog } });
		expect(() => releaseNotes(root, 'v1.3.0')).toThrow(
			/no changelog of packages\/\* says anything about 1\.3\.0$/,
		);
		expect(releaseNotes(root, 'v1.3.0-rc.1')).toBe('## @acme/engine\n\n- 2222222: A candidate.');
	});

	test('a package without a changelog and a private package are passed over', () => {
		const root = tree({
			bare: {},
			engine: { changelog: ENGINE },
			hidden: { changelog: ENGINE, private: true },
		});
		expect(releaseNotes(root, 'v1.30.0')).toBe(ENGINE_130);
	});

	test('a version no package has a section for is an error', () => {
		const root = tree({ engine: { changelog: ENGINE } });
		expect(() => releaseNotes(root, 'v9.9.9')).toThrow(
			'no changelog of packages/* says anything about 9.9.9',
		);
	});

	test.each([['v1'], ['main']])('%s is not a version tag', (tag) => {
		const root = tree({ engine: { changelog: ENGINE } });
		expect(() => releaseNotes(root, tag)).toThrow(`not a version tag: "${tag}"`);
	});

	test('a changelog with CRLF reads as one with LF', () => {
		const root = tree({
			engine: { changelog: ENGINE.replaceAll('\n', '\r\n') },
			rules: { changelog: QUIET.replaceAll('\n', '\r\n') },
		});
		expect(releaseNotes(root, 'v1.30.0')).toBe(ENGINE_130);
	});
});
