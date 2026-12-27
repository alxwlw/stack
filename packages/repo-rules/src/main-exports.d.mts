// Types of the package entry for a consumer that type-checks the engine's sources: TypeScript does not read the JSDoc
// of JavaScript in node_modules. Not named after main.mjs: a declaration of the same name would take main.mjs out of
// the type check of repo-rules itself.

/** The command line as a function: the exit code; a wrong command line and an internal error throw. */
export function run(
	argv: string[],
	env: NodeJS.ProcessEnv,
	out: (line: string) => void,
	err: (line: string) => void,
): number;

/** `run` that never throws: an error becomes a line of `err` and exit code 2. */
export function main(
	argv: string[],
	env: NodeJS.ProcessEnv,
	out: (line: string) => void,
	err: (line: string) => void,
): number;
