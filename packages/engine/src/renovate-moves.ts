import type { Canon } from './canon.ts';
import type { Drift } from './findings.ts';
import type { Repo } from './repo.ts';

type Moves = Readonly<Record<string, string>>;

const LINE_END = /[\n\r\u2028\u2029]/;

/** Text between the quotes of every string literal of a JSON, JSONC or JSON5 text, comments skipped; offsets are inside the quotes. */
export function stringLiterals(text: string): { start: number; end: number; raw: string }[] {
	const found: { start: number; end: number; raw: string }[] = [];
	// Every branch moves i forward, and an unclosed string or comment runs to the end of the text.
	let i = 0;
	while (i < text.length) {
		const quote = text[i];
		if (quote === '"' || quote === "'") {
			let end = i + 1;
			while (end < text.length && text[end] !== quote) end += text[end] === '\\' ? 2 : 1;
			if (end >= text.length) break;
			found.push({ start: i + 1, end, raw: text.slice(i + 1, end) });
			i = end + 1;
		} else if (text.startsWith('//', i)) {
			const length = text.slice(i).search(LINE_END);
			i = length === -1 ? text.length : i + length;
		} else if (text.startsWith('/*', i)) {
			const close = text.indexOf('*/', i + 2);
			i = close === -1 ? text.length : close + 2;
		} else i++;
	}
	return found;
}

/**
 * The former addresses sync rewrites in this repository. None when the canon writes the Renovate config whole: that
 * write brings the canon's text, and an insertion into the same file would collide with it.
 */
export function movesFor(repo: Repo, canon: Canon, moved: Moves = {}): Moves {
	const path = repo.renovate?.path;
	const whole = canon.files.some((f) => f.dest === path && f.strategy !== 'create-if-absent');
	return whole ? {} : moved;
}

/** The string literals of the repository's Renovate config that hold a former address; none for an unparsed config. */
export function formerLiterals(repo: Repo, moved: Moves): ReturnType<typeof stringLiterals> {
	const { renovate } = repo;
	if (renovate?.config === undefined) return [];
	// A parsed config was read as text, so the snapshot holds it.
	const text = repo.files.get(renovate.path) as string;
	return stringLiterals(text).filter((l) => Object.hasOwn(moved, l.raw));
}

// A preset address moved: one finding per config, the edit replaces the text between the quotes, so the quotes,
// comments and layout of the repository's own file stay.
export function planRenovateMoves(repo: Repo, moved: Moves): Drift[] {
	const found = formerLiterals(repo, moved);
	if (found.length === 0) return [];
	const { path } = repo.renovate as NonNullable<Repo['renovate']>;
	const to = (from: string) => moved[from] as string;
	const addresses = [...new Set(found.map((l) => l.raw))];
	return [
		{
			code: 'renovate-preset',
			target: path,
			message: `former address of a canon preset: ${addresses
				.map((from) => `"${from}" → "${to(from)}"`)
				.join(', ')} — the files at the former address only forward`,
			fix: `${path}: ${addresses.map((from) => `${from} → ${to(from)}`).join(', ')}`,
			change: {
				kind: 'splice',
				file: path,
				edits: found.map(({ start, end, raw }) => ({ start, end, text: to(raw) })),
			},
		},
	];
}
