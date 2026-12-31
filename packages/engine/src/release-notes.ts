// The text of a GitHub Release, put together from the changelogs changesets writes. Imports only `node:*` and
// engine files that do the same: the job of the release installs no dependencies.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { releasePackages, stripTagPrefix } from './release.ts';

/** The body of `## <version>` in a changelog, without the heading; undefined: the changelog has no such section. */
export function changelogSection(text: string, version: string): string | undefined {
	const lines = text.split(/\r?\n/);
	const start = lines.indexOf(`## ${version}`);
	if (start === -1) return undefined;
	// Changesets indents the lines of a change, so `## ` at the start of a line is a heading.
	const end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
	const body = lines.slice(start + 1, end === -1 ? undefined : end);
	while (body[0]?.trim() === '') body.shift();
	while (body.at(-1)?.trim() === '') body.pop();
	return body.join('\n');
}

// The lines changesets writes for a package nothing was said about: a section of these alone is empty.
const SAYS_NOTHING = [
	/^\s*$/,
	/^### \w+ Changes$/,
	/^No changes in this release\.$/,
	/^- Updated dependencies\b/,
	/^\s*- (@[^/\s]+\/)?[^@\s]+@\d[\w.+-]*$/,
];

/** The text of a GitHub Release: what the changelog of each published package says about the version, under `## <package>`. */
export function releaseNotes(root: string, tag: string): string {
	const version = stripTagPrefix(tag);
	const sections = releasePackages(root).flatMap(({ dir, name, published }) => {
		const path = join(root, 'packages', dir, 'CHANGELOG.md');
		if (!published || !existsSync(path)) return [];
		const body = changelogSection(readFileSync(path, 'utf8'), version);
		const says = body?.split('\n').some((line) => !SAYS_NOTHING.some((re) => re.test(line)));
		return says ? [`## ${name}\n\n${body}`] : [];
	});
	if (sections.length === 0) {
		throw new Error(`no changelog of packages/* says anything about ${version}`);
	}
	return sections.join('\n\n');
}
