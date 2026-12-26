import type { Drift, Finding } from './findings.ts';
import type { Repo } from './repo.ts';

// Without vcs.defaultBranch moon compares with master: on a PR the event gives the base and checks are green, but on
// a push to the default branch CI fails. The branch and its explanation are rule parameters in the canon settings.
const target = (file: string) => `${file}:vcs.defaultBranch`;

const isMap = (v: unknown): v is Record<string, unknown> =>
	v !== null && typeof v === 'object' && !Array.isArray(v);

// Only an existing file and only when vcs is a map or absent: setIn throws on a node that is not a map.
export function planMoonDefaultBranch(repo: Repo, branch: string): Drift[] {
	const top = repo.moonWorkspace;
	const file = repo.moonWorkspacePath;
	if (top === undefined || file === undefined) return [];
	const vcs = top.vcs;
	if (vcs !== undefined && !isMap(vcs)) return [];
	const current = isMap(vcs) ? vcs.defaultBranch : undefined;
	if (typeof current === 'string' && current !== '') return [];
	const from = current === undefined ? '—' : JSON.stringify(current);
	return [
		{
			code: 'moon-default-branch',
			target: target(file),
			file,
			message: `vcs.defaultBranch is not set — moon falls back to "master", and CI on a push to ${branch} dies with "ambiguous argument 'master'"`,
			fix: `${file} vcs.defaultBranch: ${from} → ${branch}`,
			change: {
				file,
				kind: 'yaml-set',
				path: ['vcs', 'defaultBranch'],
				value: branch,
			},
		},
	];
}

// vcs is not a map (`vcs:` without a value, `vcs: git`): no edit, report only.
export function checkMoonDefaultBranch(repo: Repo, branch: string, reason: string): Finding[] {
	const top = repo.moonWorkspace;
	const file = repo.moonWorkspacePath;
	if (top === undefined || file === undefined || !('vcs' in top) || isMap(top.vcs)) return [];
	return [
		{
			code: 'moon-default-branch',
			target: target(file),
			file,
			message: `vcs is not a map — set vcs.defaultBranch (${branch}, ${reason}) by hand`,
		},
	];
}
