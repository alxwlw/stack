import { renderChanges } from './apply.ts';
import type { Canon } from './canon.ts';
import { plan } from './check.ts';
import { type Exception, isHeld, resolve } from './exceptions.ts';
import { WORKSPACE_FILE } from './repo.ts';
import { testRepo } from './testkit.ts';

// sync on values: the plan (with the repository's exceptions) → holding → the resulting text of pnpm-workspace.yaml;
// the disk takes no part.
export function renderedWorkspace(text: string, c: Canon, exceptions: Exception[] = []): string {
	const repo = testRepo(c, { [WORKSPACE_FILE]: text });
	const applied = resolve(plan(repo, c, exceptions), exceptions).findings.filter((d) => !isHeld(d));
	return (
		renderChanges(
			repo.files,
			applied.map((d) => d.change),
		).get(WORKSPACE_FILE) ?? text
	);
}
