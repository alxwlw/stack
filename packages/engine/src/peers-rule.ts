// The peers group over Repo: the rule is the outcome of `pnpm peers check` against the baseline (checkPeers); the
// reading (readPeers) and the group itself (peersGroup) go through the pnpm port. A separate module, because
// repo.ts takes baseline parsing from peers.ts, and a rule in peers.ts would close an import cycle.

import type { Finding } from './findings.ts';
import {
	comparePeers,
	type PeerEntry,
	peersBaselineFile,
	type PeersOutcome,
	peersOutcome,
	type PeersReader,
} from './peers.ts';
import { LOCKFILE, type Repo } from './repo.ts';
import type { RuleGroupModule } from './rule-group.ts';

const TARGET = 'pnpm peers check';

const where = (e: PeerEntry): string => `${e.peer} in ${e.importer}`;

// A baseline record in words: the kind, the declaring package and the found version line, where the kind has them.
function recorded(e: PeerEntry): string {
	switch (e.kind) {
		case 'unmet':
			return `unmet by ${e.by} (found ${e.found})`;
		case 'missing':
			return `missing by ${e.by}`;
		case 'conflict':
			return 'conflict';
	}
}

// Reading for the peers group: without pnpm-lock.yaml the port is not called, the outcome is unavailable with the
// reason "no pnpm-lock.yaml". Without a lock pnpm would answer `{}` with code 0, that is, "clean", so it is not called.
export function readPeers(repo: Repo, repoRoot: string, read: PeersReader): PeersOutcome {
	if (!repo.paths.has(LOCKFILE)) return { unavailable: `no ${LOCKFILE}` };
	return peersOutcome(read(repoRoot));
}

// An unparsed baseline yields a finding in the loader and is not treated as an empty baseline.
export function checkPeers(repo: Repo, outcome: PeersOutcome, command: string): Finding[] {
	if ('unavailable' in outcome) {
		return [{ code: 'peers-unavailable', target: TARGET, message: outcome.unavailable }];
	}
	const file = peersBaselineFile(command);
	if (repo.paths.has(file) && repo.peersBaseline === undefined) return [];
	const { added, stale } = comparePeers(outcome.issues, repo.peersBaseline ?? []);
	return [
		...added.map((i): Finding => ({
			code: 'peer-dependency',
			target: where(i.entry),
			message: `${i.detail}; not in ${file}`,
		})),
		...stale.map((e): Finding => ({
			code: 'stale-peer-baseline',
			target: where(e),
			message: `recorded ${recorded(e)} is gone; drop it with: ${command} peers-baseline`,
		})),
	];
}

// The peers group: the outcome is read through the pnpm port, the group has no notes.
export const peersGroup: RuleGroupModule<PeersReader> = (ctx, read) => ({
	findings: checkPeers(
		ctx.repo,
		readPeers(ctx.repo, ctx.repoRoot, read),
		ctx.canon.settings.command,
	),
	notes: [],
});
