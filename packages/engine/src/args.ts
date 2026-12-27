// Parsing of the command line, one for every command of the engine. Imports only `node:util`: the author command
// runs without installed dependencies.
import { parseArgs, type ParseArgsConfig } from 'node:util';

/** A usage error: a line to err and exit code 2. */
export class UsageError extends Error {}

export function usage(message: string): never {
	throw new UsageError(message);
}

/** `parseArgs` with positionals allowed; its exception is a usage error with its text. */
export function parseFlags(
	argv: readonly string[],
	options: NonNullable<ParseArgsConfig['options']>,
	seeHelp: string,
): ReturnType<typeof parseArgs> {
	try {
		return parseArgs({ args: [...argv], allowPositionals: true, options });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		// Node's advice about positional arguments is dropped: no flag takes one, so it misleads.
		const reason = message
			.replace(/\. To specify a positional argument.*$/s, '')
			.replace(/\.$/, '');
		return usage(`${reason}. See ${seeHelp}`);
	}
}
