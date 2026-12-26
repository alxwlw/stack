// The command of a canon author, `stack-engine`: argv, environment, cwd and ports on input, an exit code on output.
// Imports only `node:*` and engine files that do the same: publishing runs without installed dependencies.
import type { parseArgs, ParseArgsConfig } from 'node:util';

import { parseFlags, usage, UsageError } from './args.ts';
import { columns, wrap } from './help.ts';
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

const PROGRAM = 'stack-engine';

export interface AuthorPorts {
	print: Print;
	publisher: (input: PublisherInput) => Publisher;
}

export interface AuthorContext {
	args: readonly string[]; // the positionals after the command
	flags: ReturnType<typeof parseArgs>['values'];
	env: NodeJS.ProcessEnv;
	cwd: string; // the root of the canon repository
	ports: AuthorPorts;
}

export interface AuthorCommand {
	args?: string; // '<X.Y.Z>': the placeholder of the one required argument
	flags: Readonly<Record<string, { value?: string; text: string }>>; // `value`: '<name>'; absent for a boolean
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

// The argument of a command that declares one: runAuthor refuses to run it without.
const argument = (args: readonly string[]): string => String(args[0]);

export const AUTHOR_COMMANDS: Record<string, AuthorCommand> = {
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
			'Publishes every package of packages/* that is not private, in the order of their directories, skips a version the registry already has, and waits until each version can be installed.',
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
		'Releases a canon repository; run it from the root of the repository.',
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
	const flags = Object.entries(command.flags).map(
		([flag, { value, text }]) =>
			[value === undefined ? `--${flag}` : `--${flag} ${value}`, text] as const,
	);
	const line = [
		PROGRAM,
		name,
		...(command.args === undefined ? [] : [command.args]),
		...flags.map(([label]) => `[${label}]`),
	];
	return [
		`Usage: ${line.join(' ')}`,
		...command.about.flatMap((paragraph) => ['', ...wrap(paragraph)]),
		'',
		'Options:',
		...columns([...flags, ['-h, --help', 'show this help']]),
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
		engine: { name: string; version: string };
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
		return await command.run({
			args,
			flags: own.values,
			env: input.env,
			cwd: input.cwd,
			ports,
		});
	} catch (error) {
		ports.print('err', error instanceof Error ? error.message : String(error));
		return error instanceof UsageError ? 2 : 1;
	}
}
