// The repository that `keepcanon create` writes, as the tests of the template read it.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

import { parse as parseYaml } from 'yaml';

import { createCanon } from '../packages/engine/src/create.ts';
import { ROOT } from '../packages/engine/src/testkit.ts';
import type { WorkflowStep } from '../packages/engine/src/testkit-step.ts';
import type { Perms } from './testkit-calls.ts';

export const ENGINE_DIR = join(ROOT, 'packages', 'engine');
export const ENGINE = JSON.parse(readFileSync(join(ENGINE_DIR, 'package.json'), 'utf8')) as {
	name: string;
	version: string;
	dependencies: Record<string, string>;
};
export const CANON_FILES = 'packages/canon/canon/files/';

export type Job = {
	needs?: string;
	if?: string;
	uses?: string;
	permissions?: Perms;
	with?: Record<string, unknown>;
	secrets?: Record<string, unknown>;
	steps?: (WorkflowStep & { uses?: string; name?: string })[];
};
export type Workflow = {
	name?: string;
	on?: unknown;
	permissions?: Perms;
	concurrency?: unknown;
	jobs: Record<string, Job>;
};

/** The content of all files of the directory, except node_modules and .git. */
export function snapshot(dir: string): Record<string, string> {
	return Object.fromEntries(
		readdirSync(dir, { recursive: true, withFileTypes: true })
			.filter((e) => e.isFile())
			.map((e) => join(e.parentPath, e.name))
			.map((path) => [relative(dir, path), path] as const)
			.filter(([path]) => !/^(?:node_modules|\.git)\//.test(path))
			.toSorted(([a], [b]) => (a < b ? -1 : 1))
			.map(([path, full]) => [path, readFileSync(full, 'utf8')]),
	);
}

/** A new canon `@acme/canon` with the command `acme` in a temporary directory, the engine linked in. */
export function createdRepository(kind: 'public' | 'closed', registry: string | undefined) {
	const root = mkdtempSync(join(tmpdir(), `stack-template-${kind}-`));
	createCanon({
		dir: root,
		package: '@acme/canon',
		command: 'acme',
		repo: 'acme/canon',
		...(registry === undefined ? {} : { registry }),
		engine: ENGINE,
	});
	const link = join(root, 'node_modules', ENGINE.name);
	mkdirSync(dirname(link), { recursive: true });
	symlinkSync(ENGINE_DIR, link);

	const files = snapshot(root);
	const text = (path: string): string => {
		const found = files[path];
		if (found === undefined) throw new Error(`no file ${path}`);
		return found;
	};
	const workflow = (path: string): Workflow => parseYaml(text(path)) as Workflow;
	return { root, files, text, workflow };
}
