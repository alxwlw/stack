// Reading of docs/workflows.md by the tests that check it against the workflows and actions.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT } from '../packages/engine/src/testkit.ts';

/** The text of section `## <title>` up to the next section of the same level; a missing section is an error. */
export function workflowsSection(title: string): string {
	const found = readFileSync(join(ROOT, 'docs', 'workflows.md'), 'utf8')
		.split(`\n## ${title}\n`)[1]
		?.split(/\n## /)[0];
	if (found === undefined) throw new Error(`docs/workflows.md: no section "${title}"`);
	return found;
}

// The bodies of the yaml blocks of a section, in order.
export const yamlBlocks = (section: string): string[] =>
	[...section.matchAll(/^```yaml\n([\s\S]*?)^```$/gm)].map((match) => match[1] ?? '');
