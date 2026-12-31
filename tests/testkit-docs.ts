// Reading of the documents by the tests that check them against the repository.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT } from '../packages/engine/src/testkit.ts';

/** The text of section `## <title>` of a document of the repository, up to the next section of the same level; a
 *  missing section is an error. */
export function docSection(path: string, title: string): string {
	const found = readFileSync(join(ROOT, path), 'utf8')
		.split(`\n## ${title}\n`)[1]
		?.split(/\n## /)[0];
	if (found === undefined) throw new Error(`${path}: no section "${title}"`);
	return found;
}

export const workflowsSection = (title: string): string => docSection('docs/workflows.md', title);

// The bodies of the yaml blocks of a section, in order.
export const yamlBlocks = (section: string): string[] =>
	[...section.matchAll(/^```yaml\n([\s\S]*?)^```$/gm)].map((match) => match[1] ?? '');
