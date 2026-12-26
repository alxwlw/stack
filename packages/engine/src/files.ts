import type { Canon } from './canon.ts';
import type { Drift } from './findings.ts';
import type { Repo } from './repo.ts';

// One pass and one drift predicate for check and sync: check prints the plan, sync applies it,
// so "after sync, check is green" holds for files by construction.
export function planFiles(repo: Repo, canon: Canon): Drift[] {
	const plan: Drift[] = [];
	for (const f of canon.files) {
		// create-if-absent belongs to the repository after the first seeding: only absence counts as a difference
		// (as with existsSync: a directory and an unreadable file in place are not absence),
		// the content is not touched. Seeding with alternatives: the repo already keeps the same config under another
		// legitimate name.
		if (
			f.strategy === 'create-if-absent' &&
			[f.dest, ...(f.satisfiedBy ?? [])].some((p) => repo.paths.has(p))
		) {
			continue;
		}
		const current = repo.files.get(f.dest);
		const exists = current !== undefined;
		if (current === f.content) continue;
		plan.push({
			code: exists ? 'file-drift' : 'file-missing',
			target: f.dest,
			message: exists ? `${f.dest} differs from canon` : `canon file missing: ${f.dest}`,
			file: f.dest,
			fix: `${f.strategy === 'create-if-absent' ? 'seeded' : 'updated'} ${f.dest}`,
			change: { kind: 'write', file: f.dest, content: f.content },
		});
	}
	return plan;
}
