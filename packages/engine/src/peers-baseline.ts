// `peers-baseline`: the only place where the baseline file of the peers group is written to disk.
// init — record the current issues in a new file; lower — only remove the fixed ones; grow — also accept the new
// ones; drop-fixed (sync-pr) — remove the fixed ones; silent when there is nothing to do, but a failure is reported.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Canon } from './canon.ts';
import {
	comparePeers,
	lowerPeersBaseline,
	peersBaselineFile,
	type PeersReader,
	serializePeersBaseline,
} from './peers.ts';
import { readPeers } from './peers-rule.ts';
import { loadRepo } from './repo.ts';

export type PeersBaselineMode = 'init' | 'lower' | 'grow' | 'drop-fixed';

export interface PeersBaselineResult {
	code: 0 | 1 | 2;
	out: string[];
	err: string[];
}

const failed = (code: 1 | 2, line: string): PeersBaselineResult => ({ code, out: [], err: [line] });
const quiet = (): PeersBaselineResult => ({ code: 0, out: [], err: [] });

// Order of checks: group, file parsing, whether the file exists for the mode, lock, pnpm, growth in lower. The first
// one that fires decides; the file is written only at the very end. drop-fixed is silent where there is nothing to do.
export function peersBaseline(
	repoRoot: string,
	canon: Canon,
	mode: PeersBaselineMode,
	read: PeersReader,
): PeersBaselineResult {
	const dropFixed = mode === 'drop-fixed';
	// A canon without the peers group: the baseline is not its own; the message names the canon, not the configuration.
	if (!canon.settings.groups.includes('peers')) {
		return dropFixed
			? quiet()
			: failed(2, 'peers-baseline is not available: the canon does not offer the "peers" group');
	}
	if (!canon.rules.includes('peers')) {
		return dropFixed
			? quiet()
			: failed(2, `peers-baseline needs "peers" in "with" of ${canon.settings.configFile}`);
	}
	const file = peersBaselineFile(canon.settings.command);
	const repo = loadRepo(repoRoot, canon);
	// An unparsed file is not overwritten: it may hold records that exist nowhere else.
	const broken = repo.unreadable.find((f) => f.target === file);
	if (broken !== undefined) return failed(2, broken.message);
	const exists = repo.paths.has(file);
	if (mode === 'init' && exists) return failed(2, `${file} already exists`);
	if (mode !== 'init' && !exists) {
		return dropFixed
			? quiet()
			: failed(2, `no ${file}: run ${canon.settings.command} peers-baseline --init`);
	}
	const outcome = readPeers(repo, repoRoot, read);
	if ('unavailable' in outcome) return failed(1, outcome.unavailable);

	const current = outcome.issues;
	const baseline = repo.peersBaseline ?? [];
	const { added, stale } = comparePeers(current, baseline);
	if (mode === 'lower' && added.length > 0) {
		return {
			code: 1,
			out: [],
			err: [
				...added.map((i) => `new: ${i.entry.peer} in ${i.entry.importer} — ${i.detail}`),
				`${added.length} new entr(ies) — fix them or pass --allow-grow`,
			],
		};
	}
	if (dropFixed && stale.length === 0) return quiet();

	const next =
		mode === 'init' || mode === 'grow'
			? current.map((i) => i.entry)
			: lowerPeersBaseline(baseline, current);
	writeFileSync(join(repoRoot, file), serializePeersBaseline(next, repo.files.get(file)));
	const wrote = `wrote ${file}: ${next.length} entr(ies)`;
	const line =
		mode === 'init'
			? wrote
			: dropFixed
				? `dropped ${stale.length} fixed entr(ies) from ${file}`
				: `${wrote} (-${stale.length} fixed, +${added.length} new)`;
	return { code: 0, out: [line], err: [] };
}
