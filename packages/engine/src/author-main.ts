// Process wrapper of `stack-engine`. By its own place on disk the file finds one thing: the engine's package.json,
// for --version.
import { readFileSync } from 'node:fs';

import { runAuthor } from './author.ts';
import { npmRegistry } from './release.ts';
import { githubApi } from './rollout.ts';

export async function main(): Promise<never> {
	const engine = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
		name: string;
		version: string;
	};
	process.exit(
		await runAuthor(
			{ argv: Bun.argv.slice(2), env: process.env, cwd: process.cwd(), engine },
			{
				print: (stream, line) => (stream === 'out' ? console.log(line) : console.error(line)),
				publisher: npmRegistry,
				github: githubApi,
			},
		),
	);
}
