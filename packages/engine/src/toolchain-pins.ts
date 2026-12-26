import { isMap, isPair, isScalar, parseDocument, visit } from 'yaml';

import { lineOf, scalarSpan, type TextEdit } from './text-edits.ts';

// Copies of pins outside .prototools in a Dockerfile and a workflow: built in are the versions of node, bun, pnpm and
// proto; places and images from the rule parameters add others. The module is pure: it finds copies in the text and
// returns insertions at offsets, it builds no text.
// A workflow is parsed with `parseDocument`, but only scalar positions are taken, the file is not rebuilt from the
// tree: so quotes, comments, indents and line ends stay as they were, and the sync diff changes only the versions
// (with the hash after a replaced package version dropped and quotes added where YAML would misread the number).

// The shape of the `toolchain-pin` rule parameters: places and images the canon adds to the built-in ones.
// rule-settings.ts checks the shape, canon.ts checks against the canon; the reading of places is below.
export type PinSite =
	| { readonly kind: 'package-literal'; readonly tool: string; readonly package: string }
	| {
			readonly kind: 'action-input';
			readonly tool: string;
			readonly action: string;
			readonly input: string;
	  }
	| { readonly kind: 'installer'; readonly tool: string; readonly url: string };

export interface CatalogImage {
	readonly image: string;
	/** Tag text before the version; always a string after the check, '' by default. */
	readonly tagPrefix: string;
	readonly catalog: string;
	readonly package: string;
}

export interface ToolchainPinParams {
	readonly latest?: boolean;
	readonly sites?: readonly PinSite[];
	readonly images?: readonly CatalogImage[];
}

export type PinSiteKind = 'dockerfile' | 'workflow';
export type PinnedTool = 'node' | 'bun' | 'pnpm' | 'proto';

/** An image whose tag follows a version; version is the catalog entry value, undefined — nothing to compare with. */
export interface ImageTarget {
	readonly image: string;
	readonly tagPrefix: string;
	readonly version: string | undefined;
}

/** What to read beyond the built-in places. */
export interface PinScan {
	readonly latest: boolean;
	readonly sites: readonly PinSite[];
	readonly images: readonly ImageTarget[];
}

export const NO_SCAN: PinScan = { latest: false, sites: [], images: [] };

/** A copy of a pin: a version of a pinned tool written in the text of a file. */
export interface PinCopy {
	/** Built-in places give PinnedTool names, places from parameters give their own. */
	tool: string;
	/** As written: 1–3 numbers joined by dots, without tag suffix and hash; 'latest' with scan.latest. */
	version: string;
	/** Line number, from 1. */
	line: number;
	/** Offset of the version start in the text. */
	start: number;
	/** Offset of the end of the replaced span: for a `<package>@<version>+<hash>` literal it includes the hash. */
	end: number;
	/** An unquoted version in YAML: a number the parser could read differently. */
	plain: boolean;
	/** Only for an image tag: the catalog entry version instead of the pin by tool; undefined — nothing to compare. */
	catalog?: { target: string | undefined };
}

export interface PinChange {
	tool: string;
	line: number;
	from: string;
	to: string;
	/** Only for an image tag edit: the target is a catalog entry, not a pin. */
	follows?: 'catalog';
}

const VERSION = /^\d+(?:\.\d+){0,2}$/;
const DOCKER_IMAGE = /^(node|oven\/bun):(\d+(?:\.\d+){0,2})(?:-[A-Za-z0-9._-]+)?$/;
const DOCKER_IMAGE_LATEST = /^(node|oven\/bun):(\d+(?:\.\d+){0,2}|latest)(?:-[A-Za-z0-9._-]+)?$/;
const DOCKER_FROM = /^\s*FROM((?:\s+--[A-Za-z][\w-]*=\S*)*)\s+(\S+)/i;
// Before `pnpm@` there is no package name character; after version and hash there is no continuation of a version name.
const PNPM_LITERAL = /(?<![\w@/.-])pnpm@(\d+(?:\.\d+){0,2})(\+[^\s"']*)?(?![\w.+-])/g;
const PNPM_LITERAL_LATEST = /(?<![\w@/.-])pnpm@(\d+(?:\.\d+){0,2}|latest)(\+[^\s"']*)?(?![\w.+-])/g;
// Installer version: 1–3 numbers (or `latest`), with no continuation of a version name after it.
const INSTALLER_VERSION = /^(\d+(?:\.\d+){0,2})(?![\w.+-])/;
const INSTALLER_VERSION_LATEST = /^(\d+(?:\.\d+){0,2}|latest)(?![\w.+-])/;
/** `with` keys whose version is a copy of the pin of a built-in tool. */
export const WORKFLOW_KEYS: Readonly<Record<string, PinnedTool>> = {
	'proto-version': 'proto',
	'node-version': 'node',
	'bun-version': 'bun',
};

/** A workflow file: directly in the root `.github/workflows`. GitHub reads no nested directory or foreign `.github`. */
export const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;

/** The kind of a file by path from the repository root; undefined — copies are not searched in the file. */
export function pinSiteKind(path: string): PinSiteKind | undefined {
	const name = path.slice(path.lastIndexOf('/') + 1);
	if (name === 'Dockerfile') return 'dockerfile';
	if (name.startsWith('Dockerfile.') && !name.endsWith('.dockerignore')) return 'dockerfile';
	if (name.endsWith('.Dockerfile') && name.length > '.Dockerfile'.length) return 'dockerfile';
	if (WORKFLOW_FILE.test(path)) return 'workflow';
	if (/^\.github\/actions\/(?:.+\/)?action\.ya?ml$/.test(path)) return 'workflow';
	return undefined;
}

// The `<package>@<version>` literal (packageLiteral) has the bounds of `pnpm@`: groups `<package>@`, version, hash.
function escapeRegex(text: string): string {
	return text.replaceAll(/[$()*+.?[\\\]^{|}-]/g, String.raw`\$&`);
}

function packageLiteral(name: string, latest: boolean): RegExp {
	const escaped = escapeRegex(name);
	const version = latest ? String.raw`\d+(?:\.\d+){0,2}|latest` : String.raw`\d+(?:\.\d+){0,2}`;
	return new RegExp(
		String.raw`(?<![\w@/.-])(${escaped}@)(${version})(\+[^\s"']*)?(?![\w.+-])`,
		'g',
	);
}

function dockerfileCopies(text: string, scan: PinScan): PinCopy[] {
	const { latest } = scan;
	const copies: PinCopy[] = [];
	const literals = scan.sites.flatMap((site) =>
		site.kind === 'package-literal'
			? [{ tool: site.tool, regex: packageLiteral(site.package, latest) }]
			: [],
	);
	// Catalog image tag: the whole image, prefix, 1–3 numbers, an optional suffix; no digest and no variable.
	const images = scan.images.map((target) => ({
		target,
		regex: new RegExp(
			String.raw`^${escapeRegex(target.image)}:${escapeRegex(target.tagPrefix)}(\d+(?:\.\d+){0,2})(?:-[A-Za-z0-9._-]+)?$`,
		),
	}));
	let offset = 0;
	let line = 0;
	for (const raw of text.split('\n')) {
		line += 1;
		const lineStart = offset;
		offset += raw.length + 1;
		if (raw.trimStart().startsWith('#')) continue;
		const from = DOCKER_FROM.exec(raw);
		const imageToken = from?.[2];
		if (from !== null && imageToken !== undefined) {
			for (const { target, regex } of images) {
				const version = regex.exec(imageToken)?.[1];
				if (version === undefined) continue;
				const start =
					lineStart +
					from[0].length -
					imageToken.length +
					target.image.length +
					1 +
					target.tagPrefix.length;
				copies.push({
					tool: target.image,
					version,
					line,
					start,
					end: start + version.length,
					plain: false,
					catalog: { target: target.version },
				});
			}
		}
		const token = from?.[2];
		const image =
			token === undefined ? undefined : (latest ? DOCKER_IMAGE_LATEST : DOCKER_IMAGE).exec(token);
		if (
			from !== null &&
			token !== undefined &&
			image?.[1] !== undefined &&
			image[2] !== undefined
		) {
			const tokenStart = from[0].length - token.length;
			const start = lineStart + tokenStart + image[1].length + 1;
			copies.push({
				tool: image[1] === 'node' ? 'node' : 'bun',
				version: image[2],
				line,
				start,
				end: start + image[2].length,
				plain: false,
			});
		}
		for (const m of raw.matchAll(latest ? PNPM_LITERAL_LATEST : PNPM_LITERAL)) {
			const version = m[1];
			if (version === undefined) continue;
			const start = lineStart + m.index + 'pnpm@'.length;
			copies.push({
				tool: 'pnpm',
				version,
				line,
				start,
				end: start + version.length + (m[2]?.length ?? 0),
				plain: false,
			});
		}
		for (const { tool, regex } of literals) {
			for (const m of raw.matchAll(regex)) {
				const head = m[1];
				const version = m[2];
				if (head === undefined || version === undefined) continue;
				const start = lineStart + m.index + head.length;
				copies.push({
					tool,
					version,
					line,
					start,
					end: start + version.length + (m[3]?.length ?? 0),
					plain: false,
				});
			}
		}
	}
	return uniqueByStart(copies);
}

// Copies with one start are one place named twice (built-in and from parameters): the first is taken,
// otherwise two edits of one span would corrupt the file.
function uniqueByStart(copies: readonly PinCopy[]): PinCopy[] {
	const seen = new Set<number>();
	return copies
		.filter((copy) => {
			if (seen.has(copy.start)) return false;
			seen.add(copy.start);
			return true;
		})
		.toSorted((a, b) => a.start - b.start);
}

// A plain or quoted scalar equal to a version (or `latest`): where the edit starts and how it is written.
function versionScalar(
	value: unknown,
	text: string,
	latest: boolean,
): { version: string; start: number; plain: boolean } | undefined {
	const span = scalarSpan(value, text);
	if (span === undefined) return undefined;
	if (!(VERSION.test(span.source) || (latest && span.source === 'latest'))) return undefined;
	return { version: span.source, start: span.start, plain: span.plain };
}

// The end of the first occurrence of the address in a line followed by a space, a quote, `|` or the end of line:
// a longer address (`<address>.sig`, `<address>?v=2`) is another address. -1 — no occurrence.
function urlEnd(row: string, url: string): number {
	for (let at = row.indexOf(url); at !== -1; at = row.indexOf(url, at + 1)) {
		const end = at + url.length;
		if (end === row.length || /[\s"'|]/.test(row.charAt(end))) return end;
	}
	return -1;
}

// Copies from the value of a `run` key: lines not starting with `#` where `-- <version>` follows the installer
// address. Positions are found in the raw value text and shifted by `base`, so they are offsets in the file.
function installerCopies(
	raw: string,
	base: number,
	urls: ReadonlyMap<string, string>,
	latest: boolean,
) {
	const found: { tool: string; version: string; start: number }[] = [];
	let offset = 0;
	for (const row of raw.split('\n')) {
		const rowStart = offset;
		offset += row.length + 1;
		if (row.trimStart().startsWith('#')) continue;
		for (const [url, tool] of urls) {
			const after = urlEnd(row, url);
			if (after === -1) continue;
			// The search for ` -- ` stops at `&&`, `||` and `;`: another command follows them.
			const tail = row.slice(after);
			const cut = tail.search(/&&|\|\||;/);
			const dashes = /\s--\s+/.exec(cut === -1 ? tail : tail.slice(0, cut));
			if (dashes === null) continue;
			const from = after + dashes.index + dashes[0].length;
			const version = (latest ? INSTALLER_VERSION_LATEST : INSTALLER_VERSION).exec(row.slice(from));
			if (version?.[1] === undefined) continue;
			found.push({ tool, version: version[1], start: base + rowStart + from });
		}
	}
	return found;
}

function workflowCopies(text: string, scan: PinScan): PinCopy[] {
	const { latest } = scan;
	const doc = parseDocument(text);
	if (doc.errors.length > 0) return [];
	const copies: PinCopy[] = [];
	const urls = new Map<string, string>();
	for (const site of scan.sites) {
		if (site.kind === 'installer' && !urls.has(site.url)) urls.set(site.url, site.tool);
	}
	visit(doc, {
		Pair: (_key, pair, path) => {
			if (!isScalar(pair.key) || typeof pair.key.value !== 'string') return;
			const key = pair.key.value;
			if (key === 'run') {
				const value = pair.value;
				if (urls.size === 0 || !isScalar(value) || !value.range) return;
				if (typeof value.value !== 'string') return;
				const raw = text.slice(value.range[0], value.range[1]);
				for (const found of installerCopies(raw, value.range[0], urls, latest)) {
					copies.push({
						tool: found.tool,
						version: found.version,
						line: lineOf(text, found.start),
						start: found.start,
						end: found.start + found.version.length,
						plain: false,
					});
				}
				return;
			}
			// The key lies directly in the map under a `with` key: a step, a composite action or a reusable workflow call.
			const owner = path.at(-2);
			if (!isMap(path.at(-1)) || !isPair(owner)) return;
			if (!isScalar(owner.key) || owner.key.value !== 'with') return;
			const found = versionScalar(pair.value, text, latest);
			if (found === undefined) return;
			// The built-in place goes before places from parameters: one copy has one start.
			const tools: string[] = Object.hasOwn(WORKFLOW_KEYS, key)
				? [WORKFLOW_KEYS[key] as string]
				: [];
			// The step map that owns this `with`: its `uses` names the action up to the first `@`.
			const step = path.at(-3);
			const uses: unknown = isMap(step) ? step.get('uses') : undefined;
			const action = typeof uses === 'string' ? uses.split('@')[0] : undefined;
			for (const site of scan.sites) {
				if (site.kind === 'action-input' && site.input === key && site.action === action) {
					tools.push(site.tool);
				}
			}
			for (const tool of tools) {
				copies.push({
					tool,
					version: found.version,
					line: lineOf(text, found.start),
					start: found.start,
					end: found.start + found.version.length,
					plain: found.plain,
				});
			}
		},
	});
	return uniqueByStart(copies);
}

/** All copies in the text, in line order. */
export function pinCopies(kind: PinSiteKind, text: string, scan: PinScan = NO_SCAN): PinCopy[] {
	return kind === 'dockerfile' ? dockerfileCopies(text, scan) : workflowCopies(text, scan);
}

// `latest` becomes the whole pin; a numeric copy is the pin cut to its precision.
function pinFor(found: string, pin: string): string | undefined {
	if (found !== 'latest') return alignToPin(found, pin);
	return /^\d+\.\d+\.\d+$/.test(pin) ? pin : undefined;
}

/** The pin cut to the number of components of found; undefined — the pin is not of the form N.N.N. */
export function alignToPin(found: string, pin: string): string | undefined {
	if (!/^\d+\.\d+\.\d+$/.test(pin)) return undefined;
	return pin.split('.').slice(0, found.split('.').length).join('.');
}

// YAML reads two unquoted numbers as a number: `26.10` would become `26.1`.
function needsQuotes(version: string): boolean {
	return version.split('.').length === 2 && String(Number(version)) !== version;
}

/** Insertions that bring copies to the pins, and a description of the edits. Nothing differs — both lists empty. */
export function pinEdits(
	kind: PinSiteKind,
	text: string,
	pins: Readonly<Record<string, string | undefined>>,
	scan: PinScan = NO_SCAN,
): { changes: PinChange[]; edits: TextEdit[] } {
	const changes: PinChange[] = [];
	const edits: TextEdit[] = [];
	for (const copy of pinCopies(kind, text, scan)) {
		const pin = copy.catalog === undefined ? pins[copy.tool] : copy.catalog.target;
		const to = pin === undefined ? undefined : pinFor(copy.version, pin);
		if (to === undefined || to === copy.version) continue;
		changes.push({
			tool: copy.tool,
			line: copy.line,
			from: copy.version,
			to,
			...(copy.catalog === undefined ? {} : { follows: 'catalog' as const }),
		});
		edits.push({
			start: copy.start,
			end: copy.end,
			text: copy.plain && needsQuotes(to) ? `'${to}'` : to,
		});
	}
	return { changes, edits };
}
