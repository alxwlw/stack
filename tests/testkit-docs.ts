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

// Lines outside code blocks: a block holds neither headings nor links.
export function prose(text: string): string[] {
	let fence: string | undefined;
	return text.split('\n').filter((line) => {
		const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence === undefined) {
			fence = mark;
			return mark === undefined;
		}
		if (mark?.startsWith(fence) === true) fence = undefined;
		return false;
	});
}

// The GitHub rule: lower case, spaces → `-`, punctuation but `-` and `_` removed, a repeat gets `-1`, `-2`, …
export function anchors(text: string): Set<string> {
	const found = new Set<string>();
	const seen = new Map<string, number>();
	for (const line of prose(text)) {
		const heading = /^#{1,6}\s+(.*?)\s*$/.exec(line)?.[1];
		if (heading === undefined) continue;
		const slug = heading
			.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
			.toLowerCase()
			.replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, '')
			.replaceAll(' ', '-');
		const repeat = seen.get(slug) ?? 0;
		seen.set(slug, repeat + 1);
		found.add(repeat === 0 ? slug : `${slug}-${repeat}`);
	}
	return found;
}
