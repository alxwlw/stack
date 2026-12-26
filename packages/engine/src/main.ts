import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { main as repoRulesMain } from '@alxwlw/repo-rules';

import { readCanonPackage } from './canon-package.ts';
import { runCommand } from './command.ts';
import { ghGitHub } from './gh.ts';
import { spawnRunner } from './guardrails-port.ts';
import { jobNpmrc } from './npmrc.ts';
import type { Print } from './output.ts';
import { pnpmPeers } from './peers-port.ts';
import { npmRegistryReader } from './registry.ts';
import { inProcessRepoRules } from './repo-rules-port.ts';
import { runProcess } from './sync-pr-port.ts';

// Process wrapper: the root of the canon package comes from the entry.
// By its own place on disk the file finds one thing: the engine's package.json, for --version.
export async function main(packageRoot: URL): Promise<never> {
	// Pass-through: the arguments after `repo-rules` go to repo-rules as they are, the command's own flags are not
	// parsed here.
	// The version of the rules is the one the engine depends on, not the one installed in the consumer's repository.
	if (Bun.argv[2] === 'repo-rules') {
		// Output is collected and written out before exit: process.exit right after write cuts a pipe at 128 KiB.
		let out = '';
		let err = '';
		const code = repoRulesMain(
			Bun.argv.slice(3),
			process.env,
			(s) => void (out += `${s}\n`),
			(s) => void (err += `${s}\n`),
		);
		// A write error (disk full, pipe closed) is one line and code 2, as in the repo-rules binary.
		let writeError: Error | undefined;
		const flush = (stream: NodeJS.WriteStream, text: string) =>
			new Promise<void>((resolve) => {
				if (text)
					stream.write(text, (e) => {
						writeError ??= e ?? undefined;
						resolve();
					});
				else resolve();
			});
		await Promise.all([flush(process.stdout, out), flush(process.stderr, err)]);
		if (writeError) {
			process.stderr.write(`repo-rules: ${writeError.message}\n`);
			process.exit(2);
		}
		process.exit(code);
	}

	// Entry: the print port writes a line at once and through console — this keeps the order with the output of the child
	// processes of sync-pr, and the output is not cut off on exit.
	const print: Print = (stream, line) =>
		stream === 'out' ? console.log(line) : console.error(line);
	const env = process.env;
	const manifest = JSON.parse(
		readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
	) as { version: string };
	process.exit(
		await runCommand(
			{
				argv: Bun.argv.slice(2),
				env,
				cwd: process.cwd(),
				canon: readCanonPackage(fileURLToPath(packageRoot)),
				engineVersion: manifest.version,
			},
			{
				print,
				peers: pnpmPeers(env),
				repoRules: inProcessRepoRules,
				guardrails: (repoRoot) => spawnRunner(repoRoot),
				run: runProcess(env, print),
				github: (repoRoot) => ghGitHub(repoRoot),
				// The npmrc is read when a version is asked for: a command that asks nothing does not depend on the file.
				registry: npmRegistryReader((name) => jobNpmrc(env).forPackage(name)),
			},
		),
	);
}
