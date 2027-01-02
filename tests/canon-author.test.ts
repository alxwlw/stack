// docs/canon-author.md against what it names: the order of its sections, the anchors others link to, the commands
// that try a canon before it is published, the parts of the linter in the canon that `create` writes, and the
// workflows that a pinned commit does not cover.
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { ROOT, runTool } from '../packages/engine/src/testkit.ts';
import { anchors, docSection, prose } from './testkit-docs.ts';
import { CANON_FILES, createdRepository, snapshot } from './testkit-template.ts';

const GUIDE = 'docs/canon-author.md';
const guide = readFileSync(join(ROOT, GUIDE), 'utf8');

test('the sections go from the path to the first consumer to what comes later', () => {
	expect(prose(guide).filter((line) => line.startsWith('## '))).toStrictEqual([
		'## What you get',
		'## Create the repository',
		'## Try the canon before you publish it',
		'## The bot',
		'## Secrets',
		'## The first release',
		'## Connecting repositories',
		'## Add a tool of your own',
		'## Instructions for agents',
		'## Rollouts',
		'## Repositories without `package.json`',
		'## Moving your Renovate presets',
		'## Pinning a commit instead of `@v1`',
		'## Updating the engine',
		'## The former name',
	]);
});

// Linked from the changelog, from the README that `create` has written into canons of others, and from the package
// under the former name.
test('every anchor that is linked from outside is there, once', () => {
	const found = anchors(guide);
	for (const anchor of [
		'instructions-for-agents',
		'rollouts',
		'the-first-release',
		'the-bot',
		'secrets',
		'pinning-a-commit-instead-of-v1',
		'updating-the-engine',
		'repositories-without-packagejson',
		'moving-your-renovate-presets',
		'the-linter-of-a-new-canon',
		'a-canon-created-earlier',
		'try-the-canon-before-you-publish-it',
		'the-former-name',
	]) {
		expect(found).toContain(anchor);
		// A second heading of the same name gets `-1`.
		expect(found).not.toContain(`${anchor}-1`);
	}
});

// A canon made before the rename has the former names in files that `create` wrote once and never updates.
test('the former name names every place to change', () => {
	const section = docSection(GUIDE, 'The former name');
	const rows = section
		.split('\n')
		.filter((line) => line.startsWith('|'))
		.slice(2)
		.map((row) =>
			row
				.split('|')
				.slice(1, 3)
				.map((cell) => /`([^`]+)`/.exec(cell)?.[1]),
		);
	expect(rows).toStrictEqual([
		// The former names are written in parts: tests/product-name.test.ts reads this file.
		[`@alxwlw/stack-${'engine'}`, 'keepcanon'],
		[`stack-${'engine'}`, 'keepcanon'],
		[`alxwlw/${'stack'}/.github/`, 'alxwlw/keepcanon/.github/'],
		[`alxwlw/${'stack'}/blob/`, 'alxwlw/keepcanon/blob/'],
	]);
	const places = section.split('\n').filter((line) => line.startsWith('- '));
	expect(
		[
			'`package.json`',
			'`bunfig.toml`',
			'`src/cli.mjs`',
			'`.github/workflows/`',
			'`canon/files/`',
			'`minimumReleaseAgeExclude`',
			// The README that `create` wrote holds the package, the command and links to the documents.
			`- \`README.md\` of your canon: the package \`@alxwlw/stack-${'engine'}\`, the command \`stack-${'engine'}\` and the links to \`alxwlw/${'stack'}/blob/\`;`,
			// The version to put there.
			'version 1.31.0 or later',
		].filter((place) => !places.join('\n').includes(place)),
	).toStrictEqual([]);
	expect(docSection(GUIDE, 'Updating the engine')).toContain('](#the-former-name)');
});

test('"Try the canon": the commands run next to a new canon and change what the section says', () => {
	const blocks = [
		...docSection(GUIDE, 'Try the canon before you publish it').matchAll(
			/^```bash\n([\s\S]*?)^```$/gm,
		),
	].map((match) => (match[1] ?? '').trimEnd().split('\n'));
	const [look = [], apply = [], ...others] = blocks;
	expect(others).toStrictEqual([]);

	const base = mkdtempSync(join(tmpdir(), 'stack-try-'));
	symlinkSync(createdRepository('public', undefined).root, join(base, 'acme-canon'));
	const app = join(base, 'app');
	mkdirSync(app);
	const own = {
		'.editorconfig': 'root = true\n',
		'package.json': '{ "name": "app", "private": true, "packageManager": "pnpm@10.12.1" }\n',
		'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
	};
	for (const [path, content] of Object.entries(own)) writeFileSync(join(app, path), content);
	const run = (line: string) => runTool('sh', ['-c', line], app);

	const [init, check, ...more] = look.map(run);
	expect(more).toStrictEqual([]);
	expect(init?.status, init?.ctx).toBe(0);
	expect(check?.status, check?.ctx).toBe(1);
	// The findings go to stderr.
	const found = `${check?.stdout}${check?.stderr}`;
	expect(found).toContain('package.json:packageManager');
	const { '.acme.jsonc': config, ...rest } = snapshot(app);
	expect(config).toContain('"profile": "node"');
	expect(rest).toStrictEqual(own);

	// The second block, up to the two commands of git: the copy here is not a repository.
	expect(apply.slice(1)).toStrictEqual(['git status', 'git diff']);
	const sync = run(apply[0] ?? '');
	expect(sync.status, sync.ctx).toBe(0);
	const after = snapshot(app);
	expect(after['package.json']).not.toContain('pnpm@10.12.1');
	// Each file that `sync` wrote has a finding of its own in what `check` printed before.
	const written = Object.keys(after).filter(
		(path) => path !== '.acme.jsonc' && after[path] !== own[path as keyof typeof own],
	);
	expect(written).toContain('.editorconfig');
	expect(written.filter((path) => !found.includes(` ${path}`))).toStrictEqual([]);
});

test('"Try the canon": with proto, the canon gets its tools before its install', () => {
	const section = docSection(GUIDE, 'Try the canon before you publish it').replaceAll('\n', ' ');
	// `proto install` with no tool name: the commands for the copy name one each.
	const tools = section.indexOf('run `proto install` if you use proto');
	const install = section.indexOf('`pnpm install`');
	expect(tools).toBeGreaterThan(-1);
	expect(install).toBeGreaterThan(tools);
	expect(install).toBeLessThan(section.indexOf('Put a copy'));
});

test('the guide does not tie the delay on fresh versions to the setting of the repository', () => {
	const section = (title: string) => docSection(GUIDE, title).replaceAll('\n', ' ');
	const delay = section('Connecting repositories');
	expect(delay).toContain('has a delay of a day without that setting');
	expect(delay).toContain('an install from the lockfile refuses the version without it');
	// Each case in a paragraph of its own: `sync` writes the exclude list only where the repository sets the delay.
	const paragraphs = docSection(GUIDE, 'Connecting repositories')
		.split('### A delay on fresh versions\n')[1]
		?.split('\n\n')
		.map((paragraph) => paragraph.replaceAll('\n', ' '));
	const holding = (words: string) => paragraphs?.filter((paragraph) => paragraph.includes(words));
	const [sync = '', ...others] = holding('`acme sync` keeps your own packages') ?? [];
	expect(others).toStrictEqual([]);
	expect(sync).toStartWith('With `minimumReleaseAge` set, `pnpm add` refuses a young version');
	expect(sync).toContain('add these two entries by hand');
	const [old = ''] = holding('still on pnpm 10') ?? [];
	expect(old).toContain('does not set `minimumReleaseAge` gets no line from `pnpm add`');
	expect(old).toContain('first add the three entries');
	expect(section('Try the canon before you publish it')).toContain(
		'the delay that pnpm puts on fresh versions',
	);
});

test('"The bot": the App is not needed on the canon repository, where the rollout takes two secrets', () => {
	const section = docSection(GUIDE, 'The bot').replaceAll('\n', ' ');
	expect(section).toContain('does not have to be installed on the canon repository');
	expect(section).toContain('only the two [secrets](#secrets)');
	const rollout = createdRepository('public', undefined).text('.github/workflows/rollout.yml');
	expect([...rollout.matchAll(/secrets\.(\w+)/g)].map((match) => match[1])).toStrictEqual([
		'ACME_BOT_APP_ID',
		'ACME_BOT_PRIVATE_KEY',
	]);
});

test('"Add a tool of your own": the manifest entries and the pin are those of the linter in the template', () => {
	const section = docSection(GUIDE, 'Add a tool of your own');
	const canon = (path: string) =>
		readFileSync(join(ROOT, 'packages/engine/template/common/packages/canon/canon', path), 'utf8');
	const blocks = [...section.matchAll(/^ *```json\n([\s\S]*?)^ *```$/gm)].map((m) => m[1] ?? '');
	expect(blocks).toHaveLength(1);
	const manifest = JSON.parse(canon('manifest.json').replaceAll('__COMMAND__', '<command>')) as {
		files: { src: string }[];
	};
	const linter = manifest.files.filter((entry) => /oxlintrc|-lint\.yml$/.test(entry.src));
	expect(linter).toHaveLength(2);
	expect(JSON.parse(blocks[0] ?? 'null')).toStrictEqual(linter);
	for (const { src } of linter) {
		expect(section).toContain(`\`${src}\``);
		// The file of the entry is one that `create` writes.
		const file = src.replace('<command>', 'acme');
		expect(Object.keys(createdRepository('public', undefined).files)).toContain(
			`${CANON_FILES}${file.replace('files/', '')}`,
		);
	}
	const catalogs = JSON.parse(canon('catalogs.json')) as { dev: Record<string, string> };
	expect(Object.keys(catalogs.dev)).toContain('oxlint');
	expect(section).toContain('`oxlint` in the `dev` catalog of `catalogs.json`');
});

test('"Pinning a commit": both lists name every workflow that calls the setup action at @v1', () => {
	const directory = join(ROOT, '.github/workflows');
	const callers = readdirSync(directory)
		.filter((file) =>
			readFileSync(join(directory, file), 'utf8').includes(
				'alxwlw/keepcanon/.github/actions/setup@v1',
			),
		)
		.toSorted((a, b) => a.localeCompare(b));
	// Each list may break across lines.
	const section = docSection(GUIDE, 'Pinning a commit instead of `@v1`').replaceAll(/\s+/g, ' ');
	const names = (list: RegExp) =>
		[...(list.exec(section)?.[1] ?? '').matchAll(/`([^`]+\.yml)`/g)]
			.map((m) => m[1] ?? '')
			.toSorted((a, b) => a.localeCompare(b));
	expect(names(/What the pin does not cover: (.*?) call the setup action/)).toStrictEqual(callers);
	expect(names(/point the `setup@v1` lines of (.*?) at a commit of the fork/)).toStrictEqual(
		callers,
	);
});
