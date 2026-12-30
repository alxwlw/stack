import { describe, expect, test } from 'bun:test';

import type { CanonSource } from './canon.ts';
import { COMMANDS, FLAGS } from './command.ts';
import { commandHelp, generalHelp, versionLine } from './help.ts';
import { ACME_SETTINGS, acmeSource } from './testkit-sources.ts';

const GENERAL = `Usage: acme <command> [options]

Keeps a repository in line with the canon of @acme/canon 3.0.0.

Commands:
  init            create .acme.jsonc for a profile
  sync            write what the canon owns into the repository
  check           report what has drifted from the canon; writes nothing
  sync-pr         sync, commit, push and open a pull request; for the sync workflow
  peers-baseline  not available: the canon does not offer the "peers" group
  repo-rules      run the repo-rules of this version; takes its own arguments

Options:
  --repo <path>  repository to work on (default: the current directory)
  -h, --help     show this help; "acme <command> --help" describes a command
  --version      print the versions of the canon and the engine`;

const CHECK = `Usage: acme check [--base <ref>] [--repo <path>]

Reports what has drifted from the canon and what to fix by hand. Writes nothing.

Options:
  --base <ref>   ref to compare the branch with: the base of a pull request
  --repo <path>  repository to work on (default: the current directory)
  -h, --help     show this help

Exit codes:
  0  nothing has drifted
  1  there are findings; the hint under the list counts how many of them "acme sync" fixes
  2  usage or configuration error`;

const withSettings = (over: Partial<CanonSource['settings']>): CanonSource =>
	acmeSource({ settings: { ...ACME_SETTINGS, ...over } });

const help = (name: keyof typeof COMMANDS, source = acmeSource()) =>
	commandHelp(name, COMMANDS[name], source);

// The paragraphs of command help between the Usage line and the flag block.
const about = (lines: string[]) => lines.slice(2, lines.indexOf('Options:') - 1);

test('general acme help is verbatim', () => {
	expect(generalHelp(acmeSource(), COMMANDS).join('\n')).toBe(GENERAL);
});

test('a canon with the peers group: peers-baseline writes the baseline of that group', () => {
	const source = withSettings({ groups: ['peers', 'repo-rules'] });
	expect(generalHelp(source, COMMANDS)).toContain(
		'  peers-baseline  write the baseline of the peers group',
	);
	expect(about(help('peers-baseline', source))).toStrictEqual([
		'Writes the baseline of the peers group. Without flags it only drops entries the lockfile no longer',
		'has.',
	]);
});

test('check help is verbatim', () => {
	expect(help('check').join('\n')).toBe(CHECK);
});

describe('help of the other commands: Usage, flags and exit codes', () => {
	const REPO = '  --repo <path>';
	const part = (lines: string[]) => ({
		usage: lines[0],
		options: lines.slice(lines.indexOf('Options:') + 1, lines.indexOf('Exit codes:') - 1),
		exits: lines.slice(lines.indexOf('Exit codes:') + 1),
	});
	const USAGE_ERROR = '  2  usage or configuration error';

	test('init', () => {
		expect(part(help('init'))).toStrictEqual({
			usage: 'Usage: acme init --profile <name> [--with <group>]... [--repo <path>]',
			options: [
				'  --profile <name>  one of: web, chain',
				'  --with <group>    optional group to enable; repeat the flag for more',
				`${REPO}     repository to work on (default: the current directory)`,
				'  -h, --help        show this help',
			],
			exits: ['  0  the file is created', USAGE_ERROR],
		});
	});

	test('sync', () => {
		expect(part(help('sync'))).toStrictEqual({
			usage: 'Usage: acme sync [--repo <path>]',
			options: [
				`${REPO}  repository to work on (default: the current directory)`,
				'  -h, --help     show this help',
			],
			exits: [
				'  0  the repository matches the canon, except for what is left to fix by hand',
				USAGE_ERROR,
			],
		});
	});

	test('sync-pr', () => {
		expect(part(help('sync-pr'))).toStrictEqual({
			usage: 'Usage: acme sync-pr [--base <branch>] [--no-install] [--repo <path>]',
			options: [
				'  --base <branch>  base branch of the pull request (default: the default branch of the repository)',
				'  --no-install     skip the wait for the registry, pnpm install and pnpm dedupe',
				`${REPO}    repository to work on (default: the current directory)`,
				'  -h, --help       show this help',
			],
			exits: [
				'  0  the pull request is open, or there is nothing to commit',
				'  1  a step failed',
				USAGE_ERROR,
			],
		});
	});

	test('peers-baseline', () => {
		expect(part(help('peers-baseline'))).toStrictEqual({
			usage: 'Usage: acme peers-baseline [--init] [--allow-grow] [--repo <path>]',
			options: [
				'  --init         record every current peer issue in a new file',
				'  --allow-grow   also record new issues; not together with --init',
				`${REPO}  repository to work on (default: the current directory)`,
				'  -h, --help     show this help',
			],
			exits: [
				'  0  the file is written',
				'  1  the peer issues could not be read, or there are new ones and no --allow-grow',
				USAGE_ERROR,
			],
		});
	});
});

test('the paragraphs of command help', () => {
	expect(about(help('init'))).toStrictEqual([
		'Creates .acme.jsonc. Refuses if the file is already there.',
		'',
		'Groups: repo-rules',
	]);
	expect(about(help('sync'))).toStrictEqual([
		'Writes the files, catalogs and pinned versions of the canon into the repository.',
	]);
	expect(about(help('sync-pr'))).toStrictEqual([
		'Runs sync, commits the whole working tree, force-pushes the branch and opens or updates the pull',
		'request. Closes the older sync pull requests of the bot into the same base and deletes their',
		'branches, unless another open pull request uses one. Meant for the sync workflow.',
		'',
		'Needs GH_TOKEN and STACK_APP_SLUG in the environment.',
	]);
	expect(about(help('peers-baseline'))).toStrictEqual([
		'Not available: the canon does not offer the "peers" group.',
	]);
});

test('init: a deprecated group is not in Groups', () => {
	const source = withSettings({ deprecatedGroups: { renovate: 'gone' } });
	expect(about(help('init', source))).toContain('Groups: repo-rules');
});

test('init: a canon without groups has no Groups paragraph', () => {
	const source = withSettings({ groups: [], deprecatedGroups: { renovate: 'gone' } });
	expect(about(help('init', source))).toStrictEqual([
		'Creates .acme.jsonc. Refuses if the file is already there.',
	]);
});

test('init: a long group list wraps at 100 characters', () => {
	const name = (letter: string, length: number) => letter.repeat(length);
	// "Groups: " (8) + 45 + ", " + 44 + "," = exactly 100: the second group stays on the first line.
	const files = [name('a', 45), name('b', 44), name('c', 3)];
	const source = acmeSource({
		settings: { ...ACME_SETTINGS, groups: [] },
		groups: { files, catalogs: [] },
	});
	expect(about(help('init', source)).slice(2)).toStrictEqual([
		`Groups: ${files[0]}, ${files[1]},`,
		files[2] as string,
	]);
});

test('init: a line of 101 characters already wraps', () => {
	// "Groups: " (8) + 45 + ", " + 45 + "," = 101.
	const files = ['a'.repeat(45), 'b'.repeat(45), 'ccc'];
	const source = acmeSource({
		settings: { ...ACME_SETTINGS, groups: [] },
		groups: { files, catalogs: [] },
	});
	expect(about(help('init', source)).slice(2)).toStrictEqual([
		`Groups: ${files[0]},`,
		`${files[1]}, ccc`,
	]);
});

test('no help line has trailing spaces', () => {
	const source = acmeSource();
	const lines = [
		...generalHelp(source, COMMANDS),
		...(Object.keys(COMMANDS) as (keyof typeof COMMANDS)[]).flatMap((n) => help(n)),
	];
	expect(lines.length).toBeGreaterThan(50);
	expect(lines.filter((l) => l !== l.trimEnd())).toStrictEqual([]);
});

test('the flag description agrees with how the flag is parsed', () => {
	for (const command of Object.values(COMMANDS)) {
		for (const [flag, described] of Object.entries(command.flags)) {
			const option: { type: string; multiple?: boolean } = FLAGS[flag as keyof typeof FLAGS];
			expect(described.value !== undefined, flag).toBe(option.type === 'string');
			expect(described.repeats === true, flag).toBe(option.multiple === true);
		}
	}
});

test('versionLine: canon name and version, engine version', () => {
	expect(versionLine(acmeSource(), '9.9.9')).toBe('@acme/canon 3.0.0 (engine 9.9.9)');
});
