import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { markerLines } from './block.ts';
import { type CanonPackage, checkCanonManifest } from './canon-package.ts';
import { type CanonSettings, checkSettings } from './canon-settings.ts';
import { type Profile, type StackConfig, StackConfigError } from './config.ts';
import { ownPackages, type StackManifest } from './own-packages.ts';
import type { Wanted } from './registry.ts';
import { GROUP_PINS, RULE_GROUPS, RULE_NAMES, RULE_PINS, type RuleGroup } from './rule-settings.ts';

export const SYNC_STRATEGIES = ['verbatim', 'create-if-absent', 'block'] as const;
export type SyncStrategy = (typeof SYNC_STRATEGIES)[number];

export interface CanonFile {
	src: string;
	dest: string;
	appliesTo: Profile[];
	strategy?: SyncStrategy;
	/**
	 * Group enabled through `with` in the consumer's settings file. Without a group the file goes to every consumer whose
	 * profile is in `appliesTo`.
	 */
	group?: string;
	/**
	 * For create-if-absent: other paths, any of which also satisfies the seed (a config has several legitimate names).
	 * For block: other files the canon block may be in.
	 */
	satisfiedBy?: string[];
}

// Keys of a manifest entry: Record<keyof CanonFile, true> keeps a field without a key and a key without a field from
// passing tsc.
const ENTRY_KEYS: Record<keyof CanonFile, true> = {
	src: true,
	dest: true,
	appliesTo: true,
	strategy: true,
	group: true,
	satisfiedBy: true,
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v !== '';

const isStrategy = (v: unknown): v is SyncStrategy => SYNC_STRATEGIES.some((known) => known === v);

const pathsOf = (f: CanonFile): string[] => [f.dest, ...(f.satisfiedBy ?? [])];

// A path of a block entry belongs to that entry alone among the entries of one profile: another entry would write over
// the file or put a second block in it.
function checkBlockPaths(entries: readonly CanonFile[], profile: Profile): void {
	const selected = entries.filter((e) => e.appliesTo.includes(profile));
	for (const block of selected.filter((e) => e.strategy === 'block')) {
		for (const other of selected) {
			if (other === block) continue;
			const shared = pathsOf(block).find((path) => pathsOf(other).includes(path));
			if (shared !== undefined) {
				throw new Error(
					`canon manifest: path "${shared}" of "block" entry ${block.dest} is also a path of entry ${other.dest} for profile ${profile}`,
				);
			}
		}
	}
}

// A violation in the manifest is a defect of the package, not of the consumer: a plain Error, not StackConfigError.
function checkEntry(raw: unknown, index: number, known: readonly string[]): CanonFile {
	if (!isRecord(raw)) throw new Error(`canon manifest: entry ${index}: must be an object`);
	const at = isNonEmptyString(raw.dest) ? `entry ${index} (${raw.dest})` : `entry ${index}`;
	function bad(what: string): never {
		throw new Error(`canon manifest: ${at}: ${what}`);
	}
	for (const key of Object.keys(raw)) {
		if (!Object.hasOwn(ENTRY_KEYS, key)) bad(`unknown key ${JSON.stringify(key)}`);
	}
	const { src, dest, appliesTo, strategy, group, satisfiedBy } = raw;
	if (!isNonEmptyString(dest)) return bad('"dest" must be a non-empty string');
	if (!isNonEmptyString(src)) return bad('"src" must be a non-empty string');
	if (!Array.isArray(appliesTo) || appliesTo.length === 0) {
		return bad(
			`"appliesTo" must be a non-empty array of profiles, got ${JSON.stringify(appliesTo)}`,
		);
	}
	const profiles: Profile[] = [];
	for (const p of appliesTo as unknown[]) {
		if (typeof p !== 'string' || !known.includes(p) || profiles.includes(p)) {
			return bad(
				`"appliesTo" has ${JSON.stringify(p)}: expected each of ${known.join(', ')} at most once`,
			);
		}
		profiles.push(p);
	}
	const file: CanonFile = { src, dest, appliesTo: profiles };
	if (strategy !== undefined) {
		if (!isStrategy(strategy)) {
			return bad(
				`"strategy" is ${JSON.stringify(strategy)}, expected one of ${SYNC_STRATEGIES.join(', ')}`,
			);
		}
		file.strategy = strategy;
	}
	if (group !== undefined) {
		if (!isNonEmptyString(group)) return bad('"group" must be a non-empty string');
		file.group = group;
	}
	if (satisfiedBy !== undefined) {
		if (strategy !== 'create-if-absent' && strategy !== 'block')
			return bad('"satisfiedBy" needs strategy "create-if-absent" or "block"');
		if (
			!Array.isArray(satisfiedBy) ||
			satisfiedBy.length === 0 ||
			!satisfiedBy.every(isNonEmptyString)
		) {
			return bad('"satisfiedBy" must be a non-empty array of non-empty strings');
		}
		file.satisfiedBy = satisfiedBy;
	}
	// The markers are HTML comments.
	if (file.strategy === 'block' && !pathsOf(file).every((path) => path.endsWith('.md'))) {
		return bad('"block" needs .md files');
	}
	// A repeated path would be checked and written twice.
	if (file.strategy === 'block' && new Set(pathsOf(file)).size < pathsOf(file).length) {
		return bad('"block" repeats a path');
	}
	return file;
}

// The manifest as a whole, before the first src is read. Among the entries of one Profile a dest does not repeat
// (group is not considered: the consumer picks the groups, and any two will be enabled together sooner or later).
function checkManifest(raw: unknown, known: readonly string[]): CanonFile[] {
	const files = isRecord(raw) ? raw.files : undefined;
	if (!Array.isArray(files)) throw new Error('canon manifest: "files" must be an array');
	const entries = (files as unknown[]).map((entry, index) => checkEntry(entry, index, known));
	// The plan would write both files, the applier would keep the last one, and every next plan would
	// see drift for the entry that lost.
	for (const profile of known) {
		checkBlockPaths(entries, profile);
		const seen = new Set<string>();
		for (const e of entries) {
			if (!e.appliesTo.includes(profile)) continue;
			if (seen.has(e.dest)) {
				throw new Error(`canon manifest: dest "${e.dest}" is listed twice for profile ${profile}`);
			}
			seen.add(e.dest);
		}
	}
	return entries;
}

export type CanonCatalogs = Record<string, Record<string, string>>;

// The canon of one run as a value: already filtered by profile and groups, file contents are read, the pins come
// from the canon's .prototools if it writes one. Rules and the plan accept it and do not know where the directory is.
export interface Canon {
	/**
	 * Names and texts of the canon: profiles, settings file, command, own-package patterns, sync PR texts, rule groups
	 * (`groups`, `deprecatedGroups`) and the enabled rules with parameters (`rules`).
	 */
	settings: CanonSettings;
	files: { dest: string; content: string; strategy?: SyncStrategy; satisfiedBy?: string[] }[];
	catalogs: CanonCatalogs;
	pins: Pins;
	/** Rule groups the canon offers (`settings.groups`) and the consumer enabled through with, in RULE_GROUPS order. */
	rules: RuleGroup[];
	/** Own packages: they reach the consumer with the canon, directly or as a dependency of the canon package. */
	ownPackages: readonly Wanted[];
}

// Tool pins from the canon's .prototools; a canon without that entry has no pins.
export type Pins = Readonly<Record<string, string>>;

// A pin a rule must have: after the check in readCanonSource its absence is unreachable,
// but the reader must not silently compare with undefined.
export function pinOf(pins: Pins, tool: string): string {
	const pin = pins[tool];
	if (pin === undefined) throw new Error(`canon has no ${tool} pin`);
	return pin;
}

// File and catalog groups of the canon; the deprecated and offered rule groups are in its settings.
export interface CanonGroups {
	files: string[];
	catalogs: string[];
}

// canon/ as a value: all manifest entries with contents, catalogs and group names. Read once;
// selection by profile and with is the pure step canonFor.
export interface CanonSource {
	settings: CanonSettings;
	entries: readonly (CanonFile & { content: string })[];
	catalogs: CanonCatalogs;
	groups: CanonGroups;
	/** The canon package's package.json: its dependencies are own packages that arrive transitively. */
	manifest: StackManifest;
}

// settings.json is read and checked first: a parse error names the file, not a bare SyntaxError.
function readSettings(dir: string): CanonSettings {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
	} catch (error) {
		if (error instanceof SyntaxError) {
			throw new Error(`canon settings: settings.json does not parse as JSON: ${error.message}`);
		}
		throw error;
	}
	return checkSettings(raw);
}

// A rule and a group with pins require that in every profile the canon writes .prototools outside a group (otherwise
// the pins would depend on with) and that it holds the named pins. Order: RULE_NAMES, then RULE_GROUPS, profiles
// as in the settings; the first violation is an error.
function checkPins(settings: CanonSettings, entries: CanonSource['entries']): void {
	const needs: [string, readonly string[]][] = [];
	for (const name of RULE_NAMES) {
		const pins = RULE_PINS[name];
		if (settings.rules[name] === undefined || pins === null) continue;
		const sites = name === 'toolchain-pin' ? (settings.rules['toolchain-pin']?.sites ?? []) : [];
		needs.push([`"rules.${name}"`, [...new Set([...pins, ...sites.map((s) => s.tool)])]]);
	}
	for (const group of RULE_GROUPS) {
		const pins = GROUP_PINS[group];
		if (settings.groups.includes(group) && pins !== null) {
			needs.push([`"groups" offers ${JSON.stringify(group)}, which`, pins]);
		}
	}
	for (const [key, pins] of needs) {
		for (const profile of settings.profiles) {
			const entry = entries.find(
				(e) => e.dest === '.prototools' && e.group == null && e.appliesTo.includes(profile),
			);
			if (!entry) {
				throw new Error(
					`canon settings: ${key} needs the pins of the canon's .prototools, and no manifest entry outside a group writes .prototools for profile "${profile}"`,
				);
			}
			const have = parsePins(entry.content);
			for (const pin of pins) {
				if (!Object.hasOwn(have, pin) || have[pin] === '') {
					throw new Error(
						`canon settings: ${key} needs the ${JSON.stringify(pin)} pin, and the canon's .prototools for profile "${profile}" has none`,
					);
				}
			}
		}
	}
}

// An image follows a catalog entry: the group and the entry must be in catalogs.json, otherwise a typo would silently
// switch off the image check.
function checkImages(settings: CanonSettings, catalogs: CanonCatalogs): void {
	const images = settings.rules['toolchain-pin']?.images ?? [];
	images.forEach((img, i) => {
		const group = Object.hasOwn(catalogs, img.catalog) ? catalogs[img.catalog] : undefined;
		if (group === undefined || !Object.hasOwn(group, img.package)) {
			throw new Error(
				`canon settings: "rules.toolchain-pin.images[${i}]" follows ${JSON.stringify(img.package)} of catalog ${JSON.stringify(img.catalog)}, which the canon's catalogs.json does not hold`,
			);
		}
	});
}

// The only place where canon/ is read from disk: manifest.json, settings.json and catalogs.json once each, every src
// once; the canon package's package.json arrives parsed in pkg.manifest and is checked last.
// Group names: file groups are the manifest's group field, catalog groups are the keys of catalogs.json except dev;
// deprecated and offered rule groups are `deprecatedGroups` and `groups` of the settings.
export function readCanonSource(pkg: CanonPackage): CanonSource {
	const dir = pkg.dir;
	const settings = readSettings(dir);
	const manifest = checkManifest(
		JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')),
		settings.profiles,
	);
	const catalogs = JSON.parse(readFileSync(join(dir, 'catalogs.json'), 'utf8')) as CanonCatalogs;
	const entries = manifest.map((f) => ({
		...f,
		content: readFileSync(join(dir, f.src), 'utf8'),
	}));
	for (const e of entries) {
		if (e.strategy !== 'block') continue;
		// A marker in the text of a block would read as a second or a broken block in every repository.
		const [marker] = markerLines(e.content);
		if (marker !== undefined) {
			throw new Error(
				`canon manifest: src "${e.src}" of a "block" entry has a marker line: ${marker}`,
			);
		}
	}
	const groups: CanonGroups = {
		files: [...new Set(entries.flatMap((f) => (f.group == null ? [] : [f.group])))],
		catalogs: Object.keys(catalogs).filter((g) => g !== 'dev'),
	};
	for (const name of Object.keys(settings.deprecatedGroups)) {
		if (groups.files.includes(name) || groups.catalogs.includes(name)) {
			throw new Error(
				`canon settings: "deprecatedGroups" names ${JSON.stringify(name)}, which the canon also offers`,
			);
		}
	}
	const seeds = settings.rules['canon-not-extended']?.seeds ?? {};
	for (const dest of Object.keys(seeds)) {
		if (!entries.some((e) => e.dest === dest || e.satisfiedBy?.includes(dest))) {
			throw new Error(
				`canon settings: "rules.canon-not-extended.seeds" names ${JSON.stringify(dest)}, which no manifest entry writes`,
			);
		}
	}
	checkPins(settings, entries);
	checkImages(settings, catalogs);
	return {
		settings,
		entries,
		catalogs,
		groups,
		manifest: checkCanonManifest(pkg.manifest, settings, catalogs.dev),
	};
}

// All names allowed in `with`: file, catalog, deprecated and rule groups — without duplicates,
// alphabetically.
export function knownGroups(source: Pick<CanonSource, 'groups' | 'settings'>): string[] {
	const { files, catalogs } = source.groups;
	const { deprecatedGroups, groups } = source.settings;
	return [...new Set([...files, ...catalogs, ...Object.keys(deprecatedGroups), ...groups])].sort();
}

export function assertKnownGroups(groups: readonly string[], source: CanonSource): void {
	const known = knownGroups(source);
	for (const name of groups) {
		if (!known.includes(name)) {
			throw new StackConfigError(
				`unknown group "${name}" in "with", expected one of: ${known.join(', ')}`,
			);
		}
	}
}

// The only selection predicate: an entry gets into a profile's canon if the profile is in appliesTo and the group
// (if any) is enabled through with. Test guards use it too: they have no right to a copy of their own.
export function selectEntries(source: CanonSource, cfg: StackConfig): CanonSource['entries'] {
	return source.entries.filter(
		(f) => f.appliesTo.includes(cfg.profile) && (f.group == null || cfg.with.includes(f.group)),
	);
}

// The pure step from the source to Canon: group check, entry selection, catalogs, pins, rule groups.
// Does not touch the disk.
export function canonFor(source: CanonSource, cfg: StackConfig): Canon {
	assertKnownGroups(cfg.with, source);
	const files = selectEntries(source, cfg).map((f) => ({
		dest: f.dest,
		content: f.content,
		strategy: f.strategy,
		satisfiedBy: f.satisfiedBy,
	}));
	const all = source.catalogs;
	const groups = ['dev', ...cfg.with];
	const catalogs = Object.fromEntries(
		groups.filter((g) => g in all).map((g) => [g, all[g] as Record<string, string>]),
	);
	// The pins come from the .prototools entry selected for the profile; readCanonSource has checked that they are there
	// where rules require them (RULE_PINS, GROUP_PINS). A canon without .prototools has no pins.
	const prototools = files.find((f) => f.dest === '.prototools');
	const pins = prototools ? parsePins(prototools.content) : {};
	// A rule group is enabled if the canon offers it and the consumer named it in with.
	const rules = RULE_GROUPS.filter(
		(g) => source.settings.groups.includes(g) && cfg.with.includes(g),
	);
	return {
		settings: source.settings,
		files,
		catalogs,
		pins,
		rules,
		ownPackages: ownPackages(source.catalogs.dev, source.manifest, source.settings.ownPackages),
	};
}

// Top-level string values of .prototools; the [plugins] table and non-string values are not pins.
export function parsePins(prototools: string): Record<string, string> {
	const parsed = Bun.TOML.parse(prototools) as Record<string, unknown>;
	return Object.fromEntries(
		Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'),
	);
}
