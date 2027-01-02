// The command of a canon author, `keepcanon`: argv, environment, cwd and ports on input, an exit code on output.
// Imports only `node:*` and engine files that do the same: publishing and the rollout run without installed
// dependencies; what needs them (`create` and `schema`) is imported when it runs.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { parseArgs, ParseArgsConfig } from 'node:util';

import { parseFlags, usage, UsageError } from './args.ts';
import { columns, wrap } from './help.ts';
import { syncWorkflow } from './names.ts';
import { jobNpmrc } from './npmrc.ts';
import type { Print } from './output.ts';
import {
	canonPackageDir,
	checkTag,
	lockstepVersion,
	publishAll,
	type Publisher,
	type PublisherInput,
	publishTargets,
	releasePackages,
	setVersion,
	WAIT_BUDGET,
	waitPublished,
} from './release.ts';
import { releaseNotes } from './release-notes.ts';
import { consoleOutput, exitCode, type GitHubApi, listConsumers, runRollout } from './rollout.ts';

const PROGRAM = 'keepcanon';

export interface Engine {
	name: string;
	version: string;
	dependencies: Readonly<Record<string, string>>;
}

export interface AuthorPorts {
	print: Print;
	publisher: (input: PublisherInput) => Publisher;
	github: GitHubApi;
}

export interface AuthorContext {
	args: readonly string[]; // the positionals after the command
	flags: ReturnType<typeof parseArgs>['values'];
	env: NodeJS.ProcessEnv;
	cwd: string; // the root of the canon repository; for `create`, where its directory is counted from
	engine: Engine; // the engine this command is part of
	ports: AuthorPorts;
}

export interface AuthorFlag {
	value?: string; // '<name>': the placeholder; absent for a boolean flag
	required?: true;
	text: string;
}

export interface AuthorCommand {
	args?: string; // '<X.Y.Z>': the placeholder of the one required argument
	flags: Readonly<Record<string, AuthorFlag>>;
	summary: string; // its line in the general help
	about: readonly string[]; // paragraphs of its own help
	exits: Readonly<Partial<Record<0 | 1 | 2, string>>>;
	run(ctx: AuthorContext): Promise<0 | 1 | 2>;
}

const USAGE_EXIT = 'usage error';
const WRITE_EXITS = {
	0: 'the versions are written',
	1: 'the version could not be written',
	2: USAGE_EXIT,
};

/** The canon package of the repository, for a command that cannot work without one. */
function requireCanon(cwd: string): { dir: string; command: string } {
	const canon = canonPackageDir(cwd);
	if (canon === undefined) {
		throw new Error('no canon package: packages/*/canon/settings.json not found');
	}
	return canon;
}

// The argument of a command that declares one: runAuthor refuses to run it without.
const argument = (args: readonly string[]): string => String(args[0]);

export const AUTHOR_COMMANDS: Record<string, AuthorCommand> = {
	create: {
		args: '<dir>',
		flags: {
			package: {
				value: '<name>',
				required: true,
				text: 'npm name of the canon package: @acme/canon',
			},
			command: {
				value: '<name>',
				required: true,
				text: 'command of the canon: acme; its files, branches and secrets are named after it',
			},
			repo: {
				value: '<owner/name>',
				required: true,
				text: 'GitHub repository the canon will live in: acme/canon',
			},
			registry: {
				value: '<host>',
				text: 'private npm registry to publish to: npm.pkg.github.com (default: npm, public)',
			},
		},
		summary: 'write the repository of a new canon',
		about: [
			'Writes a repository with a small canon in packages/canon, whose check, release and rollout already work, and a README.md with the steps that are left to do by hand.',
			'The directory must be new or empty. Nothing is installed, committed or sent.',
		],
		exits: { 0: 'the files are written', 1: 'a file could not be written', 2: USAGE_EXIT },
		async run({ args, flags, cwd, engine, ports }) {
			const { createCanon } = await import('./create.ts');
			const dir = resolve(cwd, argument(args));
			const written = createCanon({
				dir,
				package: String(flags.package),
				command: String(flags.command),
				repo: String(flags.repo),
				...(flags.registry === undefined ? {} : { registry: String(flags.registry) }),
				engine,
			});
			for (const path of written) ports.print('out', path);
			ports.print('out', `Next: README.md in ${dir}`);
			return 0;
		},
	},
	version: {
		args: '<X.Y.Z>',
		flags: {},
		summary: 'write one version into every package',
		about: [
			'Writes the version into every packages/*/package.json, into the dependencies between these packages and into the catalog entries of the canon package that name them.',
		],
		exits: WRITE_EXITS,
		run({ args, cwd }) {
			setVersion(cwd, argument(args));
			return Promise.resolve(0);
		},
	},
	'sync-version': {
		flags: {},
		summary: 'carry the version of the packages into the rest',
		about: [
			'The same as "version" with the version the packages already have: the step after "changeset version", which writes package.json only.',
		],
		exits: WRITE_EXITS,
		run({ cwd }) {
			setVersion(cwd, lockstepVersion(releasePackages(cwd)));
			return Promise.resolve(0);
		},
	},
	'check-tag': {
		args: '<tag>',
		flags: {},
		summary: 'refuse a tag that disagrees with a package',
		about: ['Checks that every package has the version of the tag, "v1.2.3" or "1.2.3".'],
		exits: {
			0: 'every package has that version',
			1: 'a version differs, the tag is not a version tag, or there are two canon packages',
			2: USAGE_EXIT,
		},
		run({ args, cwd }) {
			canonPackageDir(cwd); // two canon packages are refused here, not after the release
			checkTag(cwd, argument(args));
			return Promise.resolve(0);
		},
	},
	publish: {
		flags: {},
		summary: 'publish the packages and wait for the registry',
		about: [
			'Publishes every package of packages/* that is not private, a package after the packages of the repository it needs, otherwise in the order of their directories; skips a version the registry already has, and waits until each version can be installed.',
			'A package goes to its "publishConfig.registry" with the token of the npmrc of the job; without one it goes to npm with provenance, through trusted publishing.',
			'Needs NPM in the environment: the absolute path to the npm CLI (npm-cli.js), 11.5.1 or later.',
		],
		exits: {
			0: 'every version is in the registry',
			1: 'a package is not published or not served',
			2: USAGE_EXIT,
		},
		async run({ cwd, env, ports }) {
			const npm = env.NPM;
			if (!npm) {
				usage(
					`publish needs NPM, the absolute path to the npm CLI, in the environment. See ${PROGRAM} publish --help`,
				);
			}
			canonPackageDir(cwd); // two canon packages are refused
			const pkgs = releasePackages(cwd);
			const version = lockstepVersion(pkgs);
			// Every target before the first publish: a refusal in the middle would leave a partial release.
			const target = publishTargets(pkgs, jobNpmrc(env));
			for (const pkg of pkgs) if (pkg.published) target(pkg.name);
			const registry = ports.publisher({ npm, root: cwd, env, pkgs });
			await publishAll(pkgs, registry);
			await waitPublished(pkgs, version, registry, WAIT_BUDGET);
			return 0;
		},
	},
	'release-notes': {
		args: '<tag>',
		flags: {},
		summary: 'print the text of a GitHub Release',
		about: [
			'Puts together what the changelog of every package of packages/* that is not private says about the version of the tag, "v1.2.3" or "1.2.3", each under the name of its package.',
			'A package without a CHANGELOG.md, without a section for the version, or whose section says "No changes in this release." or names updated dependencies only is left out.',
			'The text goes to stdout. Nothing is sent or written.',
		],
		exits: {
			0: 'the text is printed',
			1: 'no package says anything about that version, or the tag is not a version tag',
			2: USAGE_EXIT,
		},
		run({ args, cwd, ports }) {
			ports.print('out', releaseNotes(cwd, argument(args)));
			return Promise.resolve(0);
		},
	},
	rollout: {
		flags: {
			list: { text: 'print the repositories of the next rollout and dispatch nothing' },
		},
		summary: 'dispatch the sync workflow to every consumer',
		about: [
			'Dispatches "<command>-sync.yml", named after the command of the canon, with the version as input, on the default branch of every repository of the App installations that has this workflow active.',
			'Needs STACK_BOT_APP_ID and STACK_BOT_PRIVATE_KEY in the environment, and VERSION ("1.2.3" or "v1.2.3") unless --list. ROLLOUT_WAVE_SIZE and ROLLOUT_WAVE_PAUSE_MINUTES size the waves (4 and 15).',
			'The log carries counters only. --list is the one mode that prints repository names, and it does not run in Actions.',
		],
		exits: {
			0: 'every consumer was reached',
			1: 'a failure, or there is no consumer',
			2: USAGE_EXIT,
		},
		async run({ cwd, env, flags, ports }) {
			const workflow = syncWorkflow(requireCanon(cwd).command);
			const out = consoleOutput(env.GITHUB_STEP_SUMMARY, (line) => ports.print('out', line));
			if (flags.list === true) {
				const found = await listConsumers(env, ports.github, out, workflow);
				return exitCode({ consumers: found.consumers.length, failed: found.failed });
			}
			return exitCode(await runRollout(env, ports.github, out, workflow));
		},
	},
	schema: {
		flags: { check: { text: 'write nothing; fail when the file differs' } },
		summary: 'write schema.json of the canon package',
		about: [
			'Writes the JSON schema of the config file of the canon to packages/<canon>/schema.json, next to its canon/ directory.',
		],
		exits: {
			0: 'the file is written, or with --check is up to date',
			1: 'the canon could not be read, or with --check the file is stale',
			2: USAGE_EXIT,
		},
		async run({ cwd, flags }) {
			const { dir } = requireCanon(cwd);
			const { schemaText } = await import('./schema-file.ts');
			const text = schemaText(join(cwd, 'packages', dir));
			const path = join(cwd, 'packages', dir, 'schema.json');
			if (flags.check !== true) {
				writeFileSync(path, text);
				return 0;
			}
			if (!existsSync(path) || readFileSync(path, 'utf8') !== text) {
				throw new Error(`packages/${dir}/schema.json is stale: run ${PROGRAM} schema`);
			}
			return 0;
		},
	},
};

// Flags every command answers to.
const HELP_FLAG = { help: { type: 'boolean', short: 'h' } } as const;

const optionsOf = (command: AuthorCommand): NonNullable<ParseArgsConfig['options']> =>
	Object.fromEntries(
		Object.entries(command.flags).map(([flag, { value }]) => [
			flag,
			{ type: value === undefined ? ('boolean' as const) : ('string' as const) },
		]),
	);

function generalHelp(): string[] {
	return [
		`Usage: ${PROGRAM} <command> [options]`,
		'',
		'Creates a canon repository and releases it. Every command but create runs from its root.',
		'',
		'Commands:',
		...columns(Object.entries(AUTHOR_COMMANDS).map(([name, c]) => [name, c.summary] as const)),
		'',
		'Options:',
		...columns([
			['-h, --help', `show this help; "${PROGRAM} <command> --help" describes a command`],
			['--version', 'print the name and the version of the engine'],
		]),
	];
}

function commandHelp(name: string, command: AuthorCommand): string[] {
	const flags = Object.entries(command.flags).map(([flag, described]) => ({
		...described,
		label: described.value === undefined ? `--${flag}` : `--${flag} ${described.value}`,
	}));
	const line = [
		PROGRAM,
		name,
		...(command.args === undefined ? [] : [command.args]),
		...flags.map((f) => (f.required ? f.label : `[${f.label}]`)),
	];
	return [
		`Usage: ${line.join(' ')}`,
		...command.about.flatMap((paragraph) => ['', ...wrap(paragraph)]),
		'',
		'Options:',
		...columns([...flags.map((f) => [f.label, f.text] as const), ['-h, --help', 'show this help']]),
		'',
		'Exit codes:',
		...Object.entries(command.exits).map(([code, text]) => `  ${code}  ${text}`),
	];
}

/** Help and --version read nothing of the repository. A usage error is a line to err and code 2, a failure of a
 *  command is a line to err and code 1. */
export async function runAuthor(
	input: {
		argv: readonly string[];
		env: NodeJS.ProcessEnv;
		cwd: string;
		engine: Engine;
	},
	ports: AuthorPorts,
): Promise<0 | 1 | 2> {
	const print = (stream: 'out' | 'err', lines: readonly string[]) => {
		for (const line of lines) ports.print(stream, line);
	};
	try {
		const first = input.argv[0] ?? '';
		const seeHelp = Object.hasOwn(AUTHOR_COMMANDS, first)
			? `${PROGRAM} ${first} --help`
			: `${PROGRAM} --help`;
		// The first pass knows the flags of all commands: it finds the command among their values.
		const every = Object.assign({}, ...Object.values(AUTHOR_COMMANDS).map(optionsOf)) as Record<
			string,
			{ type: 'boolean' | 'string' }
		>;
		const { values, positionals } = parseFlags(
			input.argv,
			{ ...every, ...HELP_FLAG, version: { type: 'boolean' } },
			seeHelp,
		);
		if (values.version) {
			print('out', [`${input.engine.name} ${input.engine.version}`]);
			return 0;
		}
		const [name, ...args] = positionals;
		if (name === undefined) {
			print(values.help ? 'out' : 'err', generalHelp());
			return values.help ? 0 : 2;
		}
		const command = Object.hasOwn(AUTHOR_COMMANDS, name) ? AUTHOR_COMMANDS[name] : undefined;
		if (command === undefined) {
			const available = Object.keys(AUTHOR_COMMANDS).join(', ');
			usage(`unknown command "${name}". Available: ${available}`);
		}
		if (values.help) {
			print('out', commandHelp(name, command));
			return 0;
		}
		// The second pass accepts the command's own flags only.
		const own = parseFlags(input.argv, optionsOf(command), seeHelp);
		const wanted = command.args === undefined ? 0 : 1;
		// An empty argument is a missing one: `check-tag "$UNSET"`.
		if (wanted > 0 && !args[0]) usage(`${name} needs ${command.args}. See ${seeHelp}`);
		// A stray word must not be read past: "publish dry-run" would publish.
		if (args.length > wanted) usage(`unexpected argument "${args[wanted]}". See ${seeHelp}`);
		const missing = Object.entries(command.flags).find(
			([flag, f]) => f.required && !own.values[flag],
		);
		if (missing) usage(`${name} needs --${missing[0]}. See ${seeHelp}`);
		return await command.run({
			args,
			flags: own.values,
			env: input.env,
			cwd: input.cwd,
			engine: input.engine,
			ports,
		});
	} catch (error) {
		ports.print('err', error instanceof Error ? error.message : String(error));
		return error instanceof UsageError ? 2 : 1;
	}
}
