import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CanonSource } from './canon.ts';
import { type Profile, StackConfigError } from './config.ts';

// The canon's `oxfmt --check` (printWidth 100, tab width 2) keeps a short array on one line and puts a longer one one
// element per line; `JSON.stringify(…, null, '\t')` always breaks a non-empty one. A file created by `init` has to pass
// this gate before the first edit, so `with` is laid out the same way here.
// ponytail: the width of one line of Latin characters is counted — all group names are Latin.
function withLine(items: readonly string[]): string {
	const quoted = items.map((s) => JSON.stringify(s));
	const line = `\t"with": [${quoted.join(', ')}],`;
	// A leading tab is two columns but one character in the string length.
	if (line.length + 1 <= 100) return `${line}\n`;
	return `\t"with": [\n${quoted.map((q) => `\t\t${q},\n`).join('')}\t],\n`;
}

export function initConfig(
	repoRoot: string,
	source: Pick<CanonSource, 'settings' | 'manifest'>,
	opts: { profile: Profile; with?: string[] },
): string {
	const { configFile } = source.settings;
	const path = join(repoRoot, configFile);
	if (existsSync(path)) throw new StackConfigError(`${configFile} already exists`);
	const body =
		'{\n' +
		`\t"$schema": "./node_modules/${source.manifest.name}/schema.json",\n` +
		`\t"profile": ${JSON.stringify(opts.profile)},\n` +
		withLine(opts.with ?? []) +
		'\t"exceptions": [],\n' +
		'}\n';
	writeFileSync(path, body);
	return path;
}
