import { existsSync } from 'node:fs';
import { parseArgs, type ParseArgsConfig } from 'node:util';

import {
	assertKnownGroups,
	canonFor,
	type CanonSource,
	knownGroups,
	readCanonSource,
} from './canon.ts';
import type { CanonPackage } from './canon-package.ts';
import { checkRepo, syncRepo } from './check.ts';
import { readStackConfig, StackConfigError } from './config.ts';
import type { GuardrailRunner } from './guardrails-port.ts';
import { commandHelp, generalHelp, versionLine } from './help.ts';
import { initConfig } from './init.ts';
import { checkOutput, type Print, printLines, syncOutput } from './output.ts';
import type { PeersReader } from './peers.ts';
import { peersBaseline } from './peers-baseline.ts';
import type { Registry } from './registry.ts';
import type { RepoRulesReader } from './repo-rules.ts';
import { type GitHub, type RunProcess, SYNC_PR_WAIT, syncPr } from './sync-pr.ts';

// The command function: argv, environment, cwd and ports on input, lines into the print port and an exit code on output.
// It reads nothing from the running program itself: environment, cwd and argv come as parameters, the exit is the returned code.

export type ExitCode = 0 | 1 | 2;

export interface CommandInput {
	argv: readonly string[]; // without the program name
	env: NodeJS.ProcessEnv;
	cwd: string; // repository root when --repo is not given
	canon: CanonPackage; // the canon package: the canon/ directory and its package.json
	engineVersion: string; // the version of the engine's own package.json, for --version
}

export interface CommandPorts {
	print: Print;
	peers: PeersReader;
	repoRules: RepoRulesReader;
	guardrails: (repoRoot: string) => GuardrailRunner; // factory from the root
	run: RunProcess;
	github: (repoRoot: string) => GitHub; // factory from the root
	registry: Registry;
}

/** Flags of all commands in parseArgs form; every command reads `repo`. */
export const FLAGS = {
	repo: { type: 'string' },
	profile: { type: 'string' },
	with: { type: 'string', multiple: true },
	base: { type: 'string' },
	'no-install': { type: 'boolean' },
	init: { type: 'boolean' },
	'allow-grow': { type: 'boolean' },
} as const;

export type FlagName = keyof typeof FLAGS;

// Flags every command answers to: they are not part of a command's own list.
const META_FLAGS = {
	help: { type: 'boolean', short: 'h' },
	version: { type: 'boolean' },
} as const;

type FlagValues = ReturnType<typeof parseArgs<{ options: typeof FLAGS }>>['values'];

export interface CommandContext {
	repoRoot: string; // --repo as given, otherwise cwd
	flags: { [K in FlagName]?: FlagValues[K] };
	env: NodeJS.ProcessEnv;
	ports: CommandPorts;
	source: CanonSource; // the canon, read once per run
}

/** A line of help: as is, or worded from the canon. */
export type HelpText = string | ((source: CanonSource) => string);

export interface FlagHelp {
	readonly value?: string; // '<ref>': the placeholder; absent for a boolean flag
	readonly required?: true;
	readonly repeats?: true; // may be given more than once
	readonly text: HelpText;
}

export interface Command {
	flags: Readonly<Partial<Record<Exclude<FlagName, 'repo'>, FlagHelp>>>; // what the command reads besides --repo
	summary: HelpText; // its line in the general help
	about: (source: CanonSource) => readonly string[]; // paragraphs of its own help
	exits: Readonly<Partial<Record<ExitCode, HelpText>>>;
	run(ctx: CommandContext): ExitCode | Promise<ExitCode>;
}

/** The command the entry point runs itself: it is not in the table, it comes last in the "Available" list. */
export const PASS_THROUGH = 'repo-rules';

// Usage error: a line to err and code 2, like StackConfigError.
class UsageError extends Error {}

function usage(message: string): never {
	throw new UsageError(message);
}

// One parser for all: a parseArgs exception is a usage error with its text.
function parse(
	argv: readonly string[],
	options: NonNullable<ParseArgsConfig['options']>,
	seeHelp: string,
) {
	try {
		return parseArgs({ args: [...argv], allowPositionals: true, options });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		// Node's advice about positional arguments is dropped: no command takes any, so it misleads.
		const reason = message
			.replace(/\. To specify a positional argument.*$/s, '')
			.replace(/\.$/, '');
		return usage(`${reason}. See ${seeHelp}`);
	}
}

const USAGE_EXIT = 'usage or configuration error';
const PEERS_GROUP = 'peers';
const offersPeers = (source: CanonSource) => source.settings.groups.includes(PEERS_GROUP);

// The groups a consumer can still choose: the deprecated ones are accepted but offered to nobody.
const offeredGroups = (source: CanonSource) =>
	knownGroups(source).filter((g) => !Object.hasOwn(source.settings.deprecatedGroups, g));

export const COMMANDS: Record<'init' | 'sync' | 'check' | 'sync-pr' | 'peers-baseline', Command> = {
	init: {
		flags: {
			profile: {
				value: '<name>',
				required: true,
				text: (source) => `one of: ${source.settings.profiles.join(', ')}`,
			},
			with: {
				value: '<group>',
				repeats: true,
				text: 'optional group to enable; repeat the flag for more',
			},
		},
		summary: (source) => `create ${source.settings.configFile} for a profile`,
		about(source) {
			const groups = offeredGroups(source);
			return [
				`Creates ${source.settings.configFile}. Refuses if the file is already there.`,
				...(groups.length === 0 ? [] : [`Groups: ${groups.join(', ')}`]),
			];
		},
		exits: { 0: 'the file is created', 2: USAGE_EXIT },
		run({ repoRoot, flags, ports, source }) {
			if (!existsSync(repoRoot)) usage(`--repo does not exist: ${repoRoot}`);
			const profile = flags.profile;
			const { profiles } = source.settings;
			if (!profile) usage(`--profile is required: <${profiles.join('|')}>`);
			if (!profiles.includes(profile)) {
				usage(`unknown --profile "${profile}", expected one of: ${profiles.join(', ')}`);
			}
			assertKnownGroups(flags.with ?? [], source);
			const path = initConfig(repoRoot, source, { profile, with: flags.with ?? [] });
			ports.print('out', `created ${path}`);
			return 0;
		},
	},
	sync: {
		flags: {},
		summary: 'write what the canon owns into the repository',
		about: () => [
			'Writes the files, catalogs and pinned versions of the canon into the repository.',
		],
		exits: {
			0: 'the repository matches the canon, except for what is left to fix by hand',
			2: USAGE_EXIT,
		},
		run({ repoRoot, ports, source }) {
			const cfg = readStackConfig(repoRoot, source.settings);
			printLines(
				ports.print,
				syncOutput(syncRepo(repoRoot, canonFor(source, cfg), cfg.exceptions)),
			);
			return 0;
		},
	},
	check: {
		flags: {
			base: { value: '<ref>', text: 'ref to compare the branch with: the base of a pull request' },
		},
		summary: 'report what has drifted from the canon; writes nothing',
		about: () => [
			'Reports what has drifted from the canon and what to fix by hand. Writes nothing.',
		],
		exits: {
			0: 'nothing has drifted',
			1: (source) =>
				`there are findings; the hint under the list counts how many of them "${source.settings.command} sync" fixes`,
			2: USAGE_EXIT,
		},
		run({ repoRoot, flags, env, ports, source }) {
			const cfg = readStackConfig(repoRoot, source.settings);
			const { lines, code } = checkOutput(
				checkRepo(repoRoot, canonFor(source, cfg), cfg.exceptions, {
					ports: {
						peers: ports.peers,
						'repo-rules': ports.repoRules,
						guardrails: ports.guardrails(repoRoot),
					},
					env,
					base: flags.base,
				}),
				source.settings.command,
			);
			printLines(ports.print, lines);
			return code;
		},
	},
	'sync-pr': {
		flags: {
			base: {
				value: '<branch>',
				text: 'base branch of the pull request (default: the default branch of the repository)',
			},
			'no-install': { text: 'skip the wait for the registry, pnpm install and pnpm dedupe' },
		},
		summary: 'sync, commit, push and open a pull request; for the sync workflow',
		about: () => [
			'Runs sync, commits the whole working tree, force-pushes the branch and opens or updates the pull request. Closes the older sync pull requests of the bot into the same base and deletes their branches, unless another open pull request uses one. Meant for the sync workflow.',
			'Needs GH_TOKEN and STACK_APP_SLUG in the environment.',
		],
		exits: {
			0: 'the pull request is open, or there is nothing to commit',
			1: 'a step failed',
			2: USAGE_EXIT,
		},
		run({ repoRoot, flags, env, ports, source }) {
			const appSlug = env.STACK_APP_SLUG;
			if (!env.GH_TOKEN || !appSlug) {
				usage('sync-pr needs GH_TOKEN and STACK_APP_SLUG in the environment');
			}
			return syncPr(
				{
					repoRoot,
					version: source.manifest.version,
					base: flags.base,
					appSlug,
					install: !flags['no-install'],
					wait: SYNC_PR_WAIT,
					source,
				},
				{
					run: ports.run,
					github: ports.github(repoRoot),
					registry: ports.registry,
					print: ports.print,
					peers: ports.peers,
					repoRules: ports.repoRules,
				},
			);
		},
	},
	'peers-baseline': {
		flags: {
			init: { text: 'record every current peer issue in a new file' },
			'allow-grow': { text: 'also record new issues; not together with --init' },
		},
		summary: (source) =>
			offersPeers(source)
				? `write the baseline of the ${PEERS_GROUP} group`
				: `not available: the canon does not offer the "${PEERS_GROUP}" group`,
		about: (source) => [
			offersPeers(source)
				? `Writes the baseline of the ${PEERS_GROUP} group. Without flags it only drops entries the lockfile no longer has.`
				: `Not available: the canon does not offer the "${PEERS_GROUP}" group.`,
		],
		exits: {
			0: 'the file is written',
			1: 'the peer issues could not be read, or there are new ones and no --allow-grow',
			2: USAGE_EXIT,
		},
		run({ repoRoot, flags, ports, source }) {
			if (flags.init && flags['allow-grow']) usage('--init and --allow-grow do not go together');
			const cfg = readStackConfig(repoRoot, source.settings);
			const mode = flags.init ? 'init' : flags['allow-grow'] ? 'grow' : 'lower';
			const r = peersBaseline(repoRoot, canonFor(source, cfg), mode, ports.peers);
			for (const line of r.out) ports.print('out', line);
			for (const line of r.err) ports.print('err', line);
			return r.code;
		},
	},
};

/** Error order: reading the canon first (its failure is thrown as is, before argv is parsed), parsing all flags,
 *  refusing `repo-rules` among the positionals, --version, no command (general help), unknown command,
 *  the command's --help, flags of the chosen command. Help and version do not read the repository or the config.
 *  A usage error and StackConfigError are a line to err and code 2; anything else is thrown. */
export async function runCommand(input: CommandInput, ports: CommandPorts): Promise<ExitCode> {
	const print = (stream: 'out' | 'err', lines: readonly string[]) => {
		for (const line of lines) ports.print(stream, line);
	};
	try {
		const source = readCanonSource(input.canon);
		const program = source.settings.command;
		// A parse error points at the help of the command when argv starts with one.
		const first = input.argv[0] ?? '';
		const seeHelp = Object.hasOwn(COMMANDS, first)
			? `${program} ${first} --help`
			: `${program} --help`;
		const { values: all, positionals } = parse(input.argv, { ...FLAGS, ...META_FLAGS }, seeHelp);
		if (positionals.includes(PASS_THROUGH)) {
			usage(
				`${PASS_THROUGH} takes its own arguments and must come first: ${program} ${PASS_THROUGH} [-C <dir>] <command>`,
			);
		}
		if (all.version) {
			print('out', [versionLine(source, input.engineVersion)]);
			return 0;
		}
		const name = positionals[0];
		if (name === undefined) {
			print(all.help ? 'out' : 'err', generalHelp(source, COMMANDS));
			return all.help ? 0 : 2;
		}
		if (!Object.hasOwn(COMMANDS, name)) {
			const available = [...Object.keys(COMMANDS), PASS_THROUGH].join(', ');
			usage(`unknown command "${name}". Available: ${available}`);
		}
		const command = COMMANDS[name as keyof typeof COMMANDS];
		if (all.help) {
			print('out', commandHelp(name, command, source));
			return 0;
		}
		// The second parse accepts only --repo and the command's flags: a foreign flag is Unknown option with its name.
		const own: NonNullable<ParseArgsConfig['options']> = { repo: FLAGS.repo };
		for (const flag of Object.keys(command.flags) as FlagName[]) own[flag] = FLAGS[flag];
		const { values } = parse(input.argv, own, seeHelp);
		const flags = values as CommandContext['flags'];
		return await command.run({
			repoRoot: flags.repo ?? input.cwd,
			flags,
			env: input.env,
			ports,
			source,
		});
	} catch (error) {
		if (error instanceof UsageError || error instanceof StackConfigError) {
			ports.print('err', error.message);
			return 2;
		}
		throw error;
	}
}
