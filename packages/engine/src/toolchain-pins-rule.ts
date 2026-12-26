import { type Canon, parsePins } from './canon.ts';
import { catalogState } from './catalogs.ts';
import { type Exception, holdsItem } from './exceptions.ts';
import type { Drift } from './findings.ts';
import type { Repo } from './repo.ts';
import {
	type ImageTarget,
	pinEdits,
	type PinScan,
	type PinSiteKind,
	pinSiteKind,
	type ToolchainPinParams,
} from './toolchain-pins.ts';

// The pins the copies are compared with. An exception on .prototools means the repository keeps its own toolchain:
// the lines of its own file are taken (no file or it does not parse — no pins). Otherwise the canon's pins: they are
// the pins of the file the repository will have after sync, and one sync moves both them and the copies.
function pinsFor(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Record<string, string> {
	if (!holdsItem(exceptions, { file: '.prototools', present: repo.files.has('.prototools') }))
		return canon.pins;
	const own = repo.files.get('.prototools');
	if (own === undefined) return {};
	try {
		return parsePins(own);
	} catch {
		return {};
	}
}

// The version of the catalog entry for an image tag; an exception { catalog, name } holds the entry — the repository
// keeps its own version, the tag is not compared. No group or no entry — nothing to compare with.
function imageTargets(
	repo: Repo,
	canon: Canon,
	params: ToolchainPinParams,
	exceptions: readonly Exception[],
): ImageTarget[] {
	return (params.images ?? []).map((img) => {
		const group = Object.hasOwn(canon.catalogs, img.catalog)
			? canon.catalogs[img.catalog]
			: undefined;
		const entry = { catalog: img.catalog, name: img.package };
		const state = catalogState(repo, canon, exceptions, entry);
		const held = holdsItem(exceptions, { ...entry, ...state });
		const version =
			held || group === undefined || !Object.hasOwn(group, img.package)
				? undefined
				: group[img.package];
		return { image: img.image, tagPrefix: img.tagPrefix, version };
	});
}

/** Files with version places (Dockerfile and workflow), except those the canon writes, in path order. */
export function pinFiles(
	repo: Repo,
	canon: Canon,
): { path: string; kind: PinSiteKind; text: string }[] {
	const owned = new Set(canon.files.map((f) => f.dest));
	const out: { path: string; kind: PinSiteKind; text: string }[] = [];
	for (const path of [...repo.files.keys()].sort()) {
		const kind = pinSiteKind(path);
		if (kind === undefined || owned.has(path)) continue;
		out.push({ path, kind, text: repo.files.get(path) as string });
	}
	return out;
}

// Copies of toolchain pins in Dockerfiles and workflows: one finding per file, the edit is a list of insertions at
// offsets. The rule does not look at files the canon owns (pinFiles) — all dest, both verbatim (planFiles sets their
// whole text or an exception holds it) and seeded (create-if-absent): a canon `write` is incompatible with rule
// insertions, and sync merges insertions of different rules of one file into one list. Today no dest has pin copies:
// the canon package's test owner-toolchain-pins-rule.test.ts checks it.
export function planToolchainPins(
	repo: Repo,
	canon: Canon,
	params: ToolchainPinParams,
	exceptions: readonly Exception[],
): Drift[] {
	const pins = pinsFor(repo, canon, exceptions);
	const scan: PinScan = {
		latest: params.latest ?? false,
		sites: params.sites ?? [],
		images: imageTargets(repo, canon, params, exceptions),
	};
	// An image named twice is read by its first entry — as uniqueByStart takes the first copy.
	const images = new Map((params.images ?? []).toReversed().map((img) => [img.image, img]));
	const drifts: Drift[] = [];
	for (const { path, kind, text } of pinFiles(repo, canon)) {
		const { edits, changes } = pinEdits(kind, text, pins, scan);
		if (changes.length === 0) continue;
		const tails: string[] = [];
		if (changes.some((c) => c.follows === undefined)) tails.push('pin copies follow .prototools');
		for (const image of new Set(changes.filter((c) => c.follows).map((c) => c.tool))) {
			const img = images.get(image);
			if (img !== undefined) {
				tails.push(`the tag of ${image} follows ${img.package} of catalog ${img.catalog}`);
			}
		}
		const moves = new Set(changes.map((c) => `${c.tool} ${c.from} → ${c.to}`));
		drifts.push({
			code: 'toolchain-pin',
			target: path,
			file: path,
			message: `${changes
				.map((c) => `${c.tool} ${c.from} instead of ${c.to} (line ${c.line})`)
				.join(', ')}: ${tails.join('; ')}`,
			fix: `${path}: ${[...moves].join(', ')}`,
			change: { kind: 'splice', file: path, edits },
		});
	}
	return drifts;
}
