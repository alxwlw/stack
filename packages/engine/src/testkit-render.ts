import { renderChanges } from './apply.ts';
import type { Canon } from './canon.ts';
import { plan } from './check.ts';
import { type Exception, isHeld, resolve } from './exceptions.ts';
import { WORKSPACE_FILE } from './repo.ts';
import { testRepo } from './testkit.ts';

// sync на значениях: план (с исключениями репозитория) → удержание → итоговый текст pnpm-workspace.yaml;
// диск не участвует.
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
