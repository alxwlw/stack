import { blockFile, blockState } from './block.ts';
import type { Canon } from './canon.ts';
import type { Drift, Finding } from './findings.ts';
import type { Repo } from './repo.ts';

type CanonEntry = Canon['files'][number];

// The paths that can hold the file of a seed or a block entry, dest first.
const pathsOf = (f: CanonEntry): string[] => [f.dest, ...(f.satisfiedBy ?? [])];

// The paths of a block entry that are read as text, each with the state of the block in it. A text with U+FFFD did not
// decode as UTF-8 without loss: writing it back would change the bytes outside the markers, so it is not read.
function blockTexts(repo: Repo, f: CanonEntry, command: string) {
	return pathsOf(f).flatMap((file) => {
		const text = repo.files.get(file);
		if (text === undefined || text.includes('\uFFFD')) return [];
		return [{ file, state: blockState(text, f.content, command) }];
	});
}

const write = (file: string, content: string) => ({ kind: 'write' as const, file, content });

// The block is kept fresh in every file that holds it. A missing one is added only when no file has a block or broken
// markers: to the first readable file, or, when no path exists, to a new dest.
function planBlock(repo: Repo, f: CanonEntry, command: string): Drift[] {
	const found = blockTexts(repo, f, command);
	if (found.some(({ state }) => state.kind !== 'absent')) {
		return found.flatMap(({ file, state }): Drift[] =>
			state.kind === 'differs'
				? [
						{
							code: 'file-drift',
							target: file,
							message: `canon block in ${file} differs from canon`,
							file,
							fix: `updated the canon block in ${file}`,
							change: write(file, state.next),
						},
					]
				: [],
		);
	}
	const [first] = found;
	if (first?.state.kind === 'absent') {
		const { file, state } = first;
		return [
			{
				code: 'file-drift',
				target: file,
				message: `${file} has no canon block`,
				file,
				fix: `added the canon block to ${file}`,
				change: write(file, state.next),
			},
		];
	}
	// A path that exists but is not readable leaves the block without a place: see checkBlocks.
	if (pathsOf(f).some((p) => repo.paths.has(p))) return [];
	return [
		{
			code: 'file-missing',
			target: f.dest,
			message: `canon file missing: ${f.dest}`,
			file: f.dest,
			fix: `created ${f.dest} with the canon block`,
			change: write(f.dest, blockFile(f.content, command)),
		},
	];
}

// One pass and one drift predicate for check and sync: check prints the plan, sync applies it,
// so "after sync, check is green" holds for files by construction. What sync cannot close in a block is reported by
// checkBlocks.
export function planFiles(repo: Repo, canon: Canon): Drift[] {
	const plan: Drift[] = [];
	for (const f of canon.files) {
		if (f.strategy === 'block') {
			plan.push(...planBlock(repo, f, canon.settings.command));
			continue;
		}
		// create-if-absent belongs to the repository after the first seeding: only absence counts as drift
		// (as with existsSync: a directory and an unreadable file in place are not absence),
		// the content is not touched. Seeding with alternatives: the repo already keeps the same config under another
		// legitimate name.
		if (f.strategy === 'create-if-absent' && pathsOf(f).some((p) => repo.paths.has(p))) {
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
			change: write(f.dest, f.content),
		});
	}
	return plan;
}

// The block findings without an edit: broken markers in a file, and a block with no place because none of the paths
// that exist is readable.
export function checkBlocks(repo: Repo, canon: Canon): Finding[] {
	const { command } = canon.settings;
	const report = (file: string, message: string): Finding => ({
		code: 'canon-block',
		target: file,
		message,
		file,
	});
	return canon.files.flatMap((f) => {
		if (f.strategy !== 'block') return [];
		const found = blockTexts(repo, f, command);
		if (found.length === 0) {
			const taken = pathsOf(f).find((p) => repo.paths.has(p));
			return taken === undefined
				? []
				: [report(taken, 'cannot be read as a text file, so the canon block has no place')];
		}
		return found.flatMap(({ file, state }) =>
			state.kind === 'broken'
				? [
						report(
							file,
							`${state.problem}: fix the markers by hand, or remove them and run "${command} sync"`,
						),
					]
				: [],
		);
	});
}
