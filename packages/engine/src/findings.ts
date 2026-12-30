import type { Exception } from './exceptions.ts';
import type { TextEdit } from './text-edits.ts';

interface FindingBase {
	target: string;
	message: string;
	suppressedBy?: Exception;
}

// The subject of a finding is data for matching with an exception from the consumer's settings file: a file is its dest
// (for a canon block, the path the block is in or goes to), a catalog entry is catalog+name, inline-version is name;
// for catalog-source it depends on the kind of finding: a foreign catalog (catalog+name) or a file with an `overrides`
// entry (file). exceptions.ts builds the address from them. A finding without a subject is suppressed only if the
// ADDRESS table there gives its code a fixed file (package-manager, moon-toolchain-version); no exception suppresses
// the rest.
export type Finding = FindingBase &
	(
		| {
				code:
					| 'file-drift'
					| 'file-missing'
					| 'moon-default-branch'
					| 'toolchain-pin'
					| 'action-input-pin'
					| 'release-age'
					| 'moon-v1-toolchain'
					| 'canon-not-extended'
					| 'canon-block'
					| 'catalog-source';
				file: string;
		  }
		| {
				code: 'catalog-drift' | 'catalog-missing' | 'catalog-unused' | 'catalog-source';
				catalog: string;
				name: string;
		  }
		| { code: 'inline-version' | 'release-age-exclude'; name: string }
		| {
				code:
					| 'package-manager'
					| 'engines-node'
					| 'renovate-preset'
					| 'dependabot-config'
					| 'moon-toolchain-version'
					| 'unreadable-file'
					| 'stale-exception'
					| 'peer-dependency'
					| 'stale-peer-baseline'
					| 'peers-unavailable'
					| 'repo-rules-violation'
					| 'stale-repo-rules-baseline'
					| 'repo-rules-unavailable'
					| 'guardrails-violation'
					| 'guardrails-unavailable'
					| 'workflow-hygiene';
		  }
	);
export type FindingCode = Finding['code'];
export type FindingOf<C extends FindingCode> = Finding & { code: C };

// An edit of one file as data: the applier collects the edits per file and writes it once.
// yaml-append states an intent ("the sequence at the path has one more element"), the position and the creation of the
// sequence are the applier's decision, so insertions of different rules do not depend on each other. The edits of one
// moved catalog-source pair (references, removal of the old entry, the canon entry) are correct only together: they are
// not held separately (see the comment on plan in check.ts).
export type Change =
	| { file: string; kind: 'write'; content: string }
	| { file: string; kind: 'splice'; edits: readonly TextEdit[] }
	| { file: string; kind: 'yaml-set'; path: (string | number)[]; value: string | number }
	| { file: string; kind: 'yaml-append'; path: string[]; value: string }
	| { file: string; kind: 'yaml-delete'; path: string[] }
	| { file: string; kind: 'json-set'; path: string[]; value: string };

// Drift that sync can close: a finding plus an edit. check prints message,
// sync prints fix after applyChanges. The rules of deps.ts give a Finding without an edit — report only.
export type Drift = Finding & { fix: string; change: Change };

// Drift is a finding that `sync` closes (it has a change); the rest is fixed by hand.
export function isDrift(f: Finding): f is Drift {
	return 'change' in f;
}
