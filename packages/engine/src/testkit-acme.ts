// The acme canon on disk: a package with its own entry of two statements. Built when the module loads.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { type CanonPackage, readCanonPackage } from './canon-package.ts';
import { testEnv } from './testkit.ts';
import { ACME_FILES, ACME_PACKAGE_JSON, ACME_SETTINGS } from './testkit-sources.ts';

const json = (value: unknown): string => `${JSON.stringify(value, null, '\t')}\n`;

export function writeAcmeCanon(root: string): void {
	const put = (path: string, content: string) => {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), content);
	};
	put('package.json', json(ACME_PACKAGE_JSON));
	put('canon/settings.json', json(ACME_SETTINGS));
	put(
		'canon/manifest.json',
		json({ files: ACME_FILES.map(({ content: _content, ...entry }) => entry) }),
	);
	put('canon/catalogs.json', json({ dev: {} }));
	for (const file of ACME_FILES) put(join('canon', file.src), file.content);
	// The entry is like the owner's, but the import points at start.mjs by an absolute path.
	put(
		'src/cli.mjs',
		`#!/usr/bin/env node\nimport { start } from '${join(import.meta.dir, 'start.mjs')}';\n\nawait start(new URL('..', import.meta.url));\n`,
	);
}

// The version from the package.json of the engine itself: --version prints it.
export const ENGINE_VERSION: string = (
	JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf8')) as {
		version: string;
	}
).version;

// No cleanup is needed: the directory lives under the root of the run (testkit-preload.ts).
export const ACME_ROOT: string = mkdtempSync(join(tmpdir(), 'acme-canon-'));
writeAcmeCanon(ACME_ROOT);
export const ACME_CANON: CanonPackage = readCanonPackage(ACME_ROOT);
export const ACME_ENTRY: string = join(ACME_ROOT, 'src', 'cli.mjs');

// A run of the acme entry as a process; the repository is the cwd, without --repo (the caller adds the flag). env adds to the test environment.
// code is null if a signal killed the process: such a run equals none of the expected codes.
export function runAcme(
	args: string[],
	cwd: string,
	env: Record<string, string> = {},
): { code: number | null; out: string; err: string } {
	const r = Bun.spawnSync(['bun', ACME_ENTRY, ...args], { cwd, env: { ...testEnv(), ...env } });
	return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}
