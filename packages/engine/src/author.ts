// The command of a canon author, `stack-engine`: argv, environment, cwd and ports on input, an exit code on output.
// Imports only `node:*` and engine files that do the same: publishing runs without installed dependencies.
import { parseFlags, usage, UsageError } from './args.ts';
import type { Print } from './output.ts';
import {
	checkTag,
	lockstepVersion,
	publishAll,
	type Publisher,
	releasePackages,
	setVersion,
	WAIT_BUDGET,
	waitPublished,
} from './release.ts';

export interface AuthorPorts {
	print: Print;
	publisher: (npm: string, root: string, env: NodeJS.ProcessEnv) => Publisher;
}

export interface AuthorContext {
	args: readonly string[]; // the positionals after the command
	env: NodeJS.ProcessEnv;
	cwd: string; // the root of the canon repository
	ports: AuthorPorts;
}

export interface AuthorCommand {
	args?: string; // '<X.Y.Z>': the placeholder of the one argument
	run(ctx: AuthorContext): Promise<0 | 1 | 2>;
}

const USAGE = 'usage: stack-engine version <X.Y.Z> | sync-version | check-tag <tag> | publish';

const argument = (args: readonly string[]): string => args[0] || usage(USAGE);

export const AUTHOR_COMMANDS: Record<string, AuthorCommand> = {
	version: {
		args: '<X.Y.Z>',
		run({ args, cwd }) {
			setVersion(cwd, argument(args));
			return Promise.resolve(0);
		},
	},
	'sync-version': {
		run({ cwd }) {
			// The step after `changeset version`: that one writes package.json and knows nothing about catalogs.json.
			setVersion(cwd, lockstepVersion(releasePackages(cwd)));
			return Promise.resolve(0);
		},
	},
	'check-tag': {
		args: '<tag>',
		run({ args, cwd }) {
			checkTag(cwd, argument(args));
			return Promise.resolve(0);
		},
	},
	publish: {
		async run({ cwd, env, ports }) {
			const npm = env.NPM;
			if (npm === undefined || npm === '') {
				usage(`NPM, the absolute path to the npm CLI, is not set\n${USAGE}`);
			}
			const pkgs = releasePackages(cwd);
			const version = lockstepVersion(pkgs);
			const registry = ports.publisher(npm, cwd, env);
			await publishAll(pkgs, registry);
			await waitPublished(pkgs, version, registry, WAIT_BUDGET);
			return 0;
		},
	},
};

export async function runAuthor(
	input: {
		argv: readonly string[];
		env: NodeJS.ProcessEnv;
		cwd: string;
		engine: { name: string; version: string };
	},
	ports: AuthorPorts,
): Promise<0 | 1 | 2> {
	try {
		const { positionals } = parseFlags(input.argv, {}, 'stack-engine --help');
		const [name = '', ...args] = positionals;
		const command = Object.hasOwn(AUTHOR_COMMANDS, name) ? AUTHOR_COMMANDS[name] : undefined;
		if (command === undefined) usage(USAGE);
		return await command.run({ args, env: input.env, cwd: input.cwd, ports });
	} catch (error) {
		ports.print('err', error instanceof Error ? error.message : String(error));
		return error instanceof UsageError ? 2 : 1;
	}
}
