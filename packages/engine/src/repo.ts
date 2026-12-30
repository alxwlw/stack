import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import JSON5 from 'json5';
import { type Document, parseDocument } from 'yaml';

import type { Canon } from './canon.ts';
import type { Finding } from './findings.ts';
import { parsePeersBaseline, type PeerEntry, peersBaselineFile } from './peers.ts';
import { pinSiteKind } from './toolchain-pins.ts';

// package.json in these directories is not read: a foreign or built file is not a subject of the check.
// Files with copies of toolchain pins (Dockerfile, workflow) are not read there either, for the same reasons.
// The tree walk (walkFiles) does not enter such directories.
export const SKIP = /node_modules|\.worktrees|\.moon\/cache|(^|\/)(dist|build)\//;

// Names and search order are those of Renovate itself (json, jsonc, json5 extensions for each place; the first file
// found is the config), without the deprecated package.json#renovate. JSON5.parse reads JSONC too.
export const RENOVATE_CONFIGS = [
	'renovate.json',
	'renovate.jsonc',
	'renovate.json5',
	'.github/renovate.json',
	'.github/renovate.jsonc',
	'.github/renovate.json5',
	'.gitlab/renovate.json',
	'.gitlab/renovate.jsonc',
	'.gitlab/renovate.json5',
	'.renovaterc',
	'.renovaterc.json',
	'.renovaterc.jsonc',
	'.renovaterc.json5',
];

export const WORKSPACE_FILE = 'pnpm-workspace.yaml';

export const MOON_TOOLCHAINS = '.moon/toolchains.yml';
/** The name of the toolchain config in moon 1: moon 2 reads MOON_TOOLCHAINS, not this file. */
export const MOON_TOOLCHAIN_V1 = '.moon/toolchain.yml';

export const MOON_WORKSPACE = '.moon/workspace.yml';

// Moon also reads json, jsonc, toml, pkl and hcl — out of scope. As with RENOVATE_CONFIGS: the first found wins.
export const MOON_WORKSPACES = [MOON_WORKSPACE, '.moon/workspace.yaml'];

export const DEPENDABOT_CONFIGS = ['.github/dependabot.yml', '.github/dependabot.yaml'];

// The pnpm lock: the peers rule needs it only as an existing path, pnpm reads it itself; release-age-exclude takes
// the locked versions of own packages from its text.
export const LOCKFILE = 'pnpm-lock.yaml';

// The consumer's repository as a value: rules receive it and do not read the disk themselves.
export interface Repo {
	/** Contents of the files read; an unreadable one (directory, no rights) is not in files, only in paths. */
	files: ReadonlyMap<string, string>;
	/** Which of the loader's paths exist — as with existsSync: a directory and an unreadable file also exist. */
	paths: ReadonlySet<string>;
	/** The parsed pnpm-workspace.yaml; no document means the file is missing or did not parse. */
	workspace?: Document;
	/** Parsed package.json by path from the root: the root one always, nested ones only with pnpm-workspace.yaml. */
	packages: ReadonlyMap<string, Record<string, unknown>>;
	/** The first Renovate config in Renovate's own search order; no config means the file did not parse. */
	renovate?: { path: string; config?: unknown };
	/** The parsed moon toolchains (MOON_TOOLCHAINS), top level; no field means the file is missing or did not parse. */
	moonToolchains?: Record<string, unknown>;
	/**
	 * The parsed top level of the moon workspace (the first of MOON_WORKSPACES); an empty file is an empty map; no
	 * field means the file is missing or did not parse (including a top that is not a map).
	 */
	moonWorkspace?: Record<string, unknown>;
	/** The moon workspace path read first of MOON_WORKSPACES; present when the file exists (parsed or not). */
	moonWorkspacePath?: string;
	/** The parsed peers baseline file (peersBaselineFile); no field means the file is missing or did not parse. */
	peersBaseline?: PeerEntry[];
	/**
	 * Exactly one unreadable-file finding per unparsed package.json, pnpm-workspace.yaml, first Renovate config,
	 * MOON_TOOLCHAINS, the found one of MOON_WORKSPACES and the peers baseline file.
	 */
	unreadable: Finding[];
}

const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

// Order of findings: root package.json, pnpm-workspace.yaml, nested package.json, the rest (Renovate, moon, peers).
const rank = (f: Finding): number =>
	f.target === 'package.json'
		? 0
		: f.target === WORKSPACE_FILE
			? 1
			: basename(f.target) === 'package.json'
				? 2
				: 3;

// The first line of the first yaml error: the rest is parsing context and does not go into the finding.
// split yields at least one element, so the cast to string is honest.
const firstYamlError = (doc: Document): string =>
	(doc.errors[0] as Error).message.split('\n')[0] as string;

// What was read from disk at one path: text, "no file" or a read error (the file exists but cannot be read).
export type Read = { text: string } | { missing: true } | { failed: Error };

// A disk snapshot: path from the root → read result. Key order is the adapter's read order.
export type Snapshot = ReadonlyMap<string, Read>;

// The pure part: builds Repo from a snapshot. This is the only classification of unreadable-file: a read failure and
// a parse failure of one role are one finding. Roles that are parsed: package.json (the root one always; nested ones
// only with pnpm-workspace.yaml among the paths), pnpm-workspace.yaml and the first of RENOVATE_CONFIGS among the
// paths (an unreadable one hides the rest), MOON_TOOLCHAINS, the found one of MOON_WORKSPACES, the peers baseline file.
// The loader does not parse the other paths (LOCKFILE and MOON_TOOLCHAIN_V1 among them) and reports no findings for
// them: they are in paths, the existence of MOON_TOOLCHAIN_V1 is read by the rule checkMoonV1Toolchain.
// Order of unreadable: by rank; equal ones: nested package.json in snapshot order, the rest as Renovate,
// MOON_TOOLCHAINS, MOON_WORKSPACES, the peers baseline.
export function repoFromSnapshot(snapshot: Snapshot, peersFile: string): Repo {
	const files = new Map<string, string>();
	const paths = new Set<string>();
	for (const [path, read] of snapshot) {
		if ('missing' in read) continue;
		paths.add(path);
		if ('text' in read) files.set(path, read.text);
	}
	const packages = new Map<string, Record<string, unknown>>();
	const unreadable: Finding[] = [];
	const unparsable = (target: string, reason: string): void => {
		unreadable.push({
			code: 'unreadable-file',
			target,
			message: `${target} does not parse: ${reason}`,
		});
	};

	const manifests = [...paths].filter(
		(p) => basename(p) === 'package.json' && (p === 'package.json' || paths.has(WORKSPACE_FILE)),
	);
	manifests.sort((a, b) => Number(b === 'package.json') - Number(a === 'package.json'));
	for (const file of manifests) {
		const read = snapshot.get(file) as Read;
		if ('failed' in read) {
			unparsable(file, read.failed.message);
			continue;
		}
		try {
			const doc: unknown = JSON.parse((read as { text: string }).text);
			packages.set(
				file,
				doc !== null && typeof doc === 'object' && !Array.isArray(doc)
					? (doc as Record<string, unknown>)
					: {},
			);
		} catch (err) {
			// JSON.parse throws only SyntaxError, so err has a message.
			unparsable(file, (err as Error).message);
		}
	}

	let workspace: Document | undefined;
	const workspaceRead = snapshot.get(WORKSPACE_FILE);
	if (workspaceRead !== undefined && 'failed' in workspaceRead) {
		unparsable(WORKSPACE_FILE, workspaceRead.failed.message);
	} else if (workspaceRead !== undefined && 'text' in workspaceRead) {
		const doc = parseDocument(workspaceRead.text);
		if (doc.errors.length === 0) workspace = doc;
		else unparsable(WORKSPACE_FILE, firstYamlError(doc));
	}

	const renovatePath = RENOVATE_CONFIGS.find((p) => paths.has(p));
	let renovate: Repo['renovate'];
	if (renovatePath !== undefined) {
		const read = snapshot.get(renovatePath) as Read;
		try {
			if ('failed' in read) throw read.failed;
			renovate = { path: renovatePath, config: JSON5.parse((read as { text: string }).text) };
		} catch (err) {
			renovate = { path: renovatePath };
			// JSON5.parse throws SyntaxError, read.failed is an Error from fs: both have a message.
			unparsable(renovatePath, (err as Error).message);
		}
	}
	let moonToolchains: Record<string, unknown> | undefined;
	const moonRead = snapshot.get(MOON_TOOLCHAINS);
	if (moonRead !== undefined && 'failed' in moonRead) {
		unparsable(MOON_TOOLCHAINS, moonRead.failed.message);
	} else if (moonRead !== undefined && 'text' in moonRead) {
		const doc = parseDocument(moonRead.text);
		if (doc.errors.length > 0) {
			unparsable(MOON_TOOLCHAINS, firstYamlError(doc));
		} else {
			const top: unknown = doc.toJS();
			moonToolchains =
				top !== null && typeof top === 'object' && !Array.isArray(top)
					? (top as Record<string, unknown>)
					: {};
		}
	}
	// sync writes into the found MOON_WORKSPACES file, and setIn on a non-map throws: a non-map top is unparsed here.
	let moonWorkspace: Record<string, unknown> | undefined;
	const moonWorkspacePath = MOON_WORKSPACES.find((p) => {
		const read = snapshot.get(p);
		return read !== undefined && !('missing' in read);
	});
	const workspaceMoonRead =
		moonWorkspacePath === undefined ? undefined : snapshot.get(moonWorkspacePath);
	if (moonWorkspacePath !== undefined && workspaceMoonRead !== undefined) {
		const at = moonWorkspacePath;
		if ('failed' in workspaceMoonRead) {
			unparsable(at, workspaceMoonRead.failed.message);
		} else if ('text' in workspaceMoonRead) {
			const doc = parseDocument(workspaceMoonRead.text);
			if (doc.errors.length > 0) {
				unparsable(at, firstYamlError(doc));
			} else {
				const top: unknown = doc.toJS();
				if (doc.contents === null) moonWorkspace = {};
				else if (top !== null && typeof top === 'object' && !Array.isArray(top)) {
					moonWorkspace = top as Record<string, unknown>;
				} else unparsable(at, 'top level is not a map');
			}
		}
	}
	// An unparsed baseline does not become empty: the field is absent, and the peers rule does not compare.
	let peersBaseline: PeerEntry[] | undefined;
	const peersRead = snapshot.get(peersFile);
	if (peersRead !== undefined && 'failed' in peersRead) {
		unparsable(peersFile, peersRead.failed.message);
	} else if (peersRead !== undefined && 'text' in peersRead) {
		const parsed = parsePeersBaseline(peersRead.text);
		if ('problem' in parsed) unparsable(peersFile, parsed.problem);
		else peersBaseline = parsed.entries;
	}
	unreadable.sort((a, b) => rank(a) - rank(b));
	return {
		files,
		paths,
		packages,
		unreadable,
		...(workspace && { workspace }),
		...(renovate && { renovate }),
		...(moonToolchains && { moonToolchains }),
		...(moonWorkspace && { moonWorkspace }),
		...(moonWorkspacePath !== undefined && { moonWorkspacePath }),
		...(peersBaseline !== undefined && { peersBaseline }),
	};
}

// No file, as existsSync sees it: ENOENT, ENOTDIR (a path under a regular file, for example
// `.github` is a file) and ELOOP. Any other error (EACCES, EISDIR) means the file exists but cannot be read.
const MISSING = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);

function readFile(root: string, path: string): Read {
	try {
		return { text: readFileSync(join(root, path), 'utf8') };
	} catch (err) {
		const e = err as NodeJS.ErrnoException;
		const code = e.code;
		return code !== undefined && MISSING.has(code) ? { missing: true } : { failed: e };
	}
}

// Files under dir (a path from the repository root, '' is the root itself), sorted, paths with `/`.
// A directory that cannot be read (or does not exist) is skipped silently: Bun.Glob#scanSync throws on the first
// such directory, and check and sync must not fail because of foreign data in the tree. Only a real directory is
// entered (not a symlink), with no leading dot in the name and not under SKIP; a file is only a real file.
function walkFiles(root: string, dir: string): string[] {
	let entries;
	try {
		entries = readdirSync(join(root, dir), { withFileTypes: true });
	} catch {
		return [];
	}
	const out: string[] = [];
	for (const entry of entries) {
		const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
		if (entry.isFile()) out.push(path);
		else if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIP.test(`${path}/`)) {
			out.push(...walkFiles(root, path));
		}
	}
	return out.sort();
}

// The disk adapter, without classification: dest and satisfiedBy of canon files, Renovate and dependabot configs,
// MOON_TOOLCHAINS, MOON_TOOLCHAIN_V1, MOON_WORKSPACES, the peers baseline file, LOCKFILE, pnpm-workspace.yaml and
// the root package.json; with pnpm-workspace.yaml (text or read failure) also nested package.json outside SKIP;
// always the Dockerfiles and workflows with possible pin copies (pinSiteKind) outside SKIP. The tree is walked once
// (no hidden directories), the .github/workflows and .github/actions directories by separate walks.
export function readSnapshot(root: string, canon: Canon): Snapshot {
	const candidates = new Set<string>(['package.json', WORKSPACE_FILE]);
	for (const f of canon.files) {
		candidates.add(f.dest);
		for (const p of f.satisfiedBy ?? []) candidates.add(p);
	}
	for (const p of [
		...RENOVATE_CONFIGS,
		...DEPENDABOT_CONFIGS,
		MOON_TOOLCHAINS,
		MOON_TOOLCHAIN_V1,
		...MOON_WORKSPACES,
		peersBaselineFile(canon.settings.command),
		LOCKFILE,
	])
		candidates.add(p);
	const snapshot = new Map<string, Read>();
	for (const p of candidates) snapshot.set(p, readFile(root, p));
	const tree = walkFiles(root, '');
	const workspace = snapshot.get(WORKSPACE_FILE) as Read;
	if (!('missing' in workspace)) {
		for (const file of tree) {
			if (basename(file) === 'package.json' && !SKIP.test(file) && !candidates.has(file)) {
				snapshot.set(file, readFile(root, file));
			}
		}
	}
	for (const file of [
		...tree,
		...walkFiles(root, '.github/workflows'),
		...walkFiles(root, '.github/actions'),
	]) {
		if (SKIP.test(file) || pinSiteKind(file) === undefined || snapshot.has(file)) continue;
		snapshot.set(file, readFile(root, file));
	}
	return snapshot;
}

// A verbatim canon file is compared by content, so an unreadable one (a directory, for example) is absent for the
// rule: file-missing, then sync fails with EISDIR — loudly, on purpose. Of a create-if-absent dest/satisfiedBy the
// rules need the path; canon-not-extended also reads the text, and the loader parses a Renovate config among them. A
// block entry needs the text of its paths and, where none is readable, their existence.
// Dependabot configs and MOON_TOOLCHAIN_V1 are needed only as existing paths, LOCKFILE also as text (the loader
// parses none of these three).
export function loadRepo(root: string, canon: Canon): Repo {
	return repoFromSnapshot(readSnapshot(root, canon), peersBaselineFile(canon.settings.command));
}
