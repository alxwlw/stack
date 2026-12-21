import { isMap, isPair, isScalar, parseDocument, visit } from 'yaml';

// Копии пинов тулчейна вне .prototools: версии node, bun, pnpm и proto, повторённые в Dockerfile и
// в workflow. Модуль чистый: находит копии в тексте и переписывает их вставкой по смещениям.
// Workflow разбирается `parseDocument`, но берутся только позиции скаляров, файл не пересобирается
// из дерева: так кавычки, комментарии, отступы и концы строк остаются как были, а в диффе sync
// меняются одни цифры версии.

// Форма параметров правила `toolchain-pin`: места и образы, которые канон добавляет к встроенным.
// Проверку формы делает rule-settings.ts, сверку с каноном — canon.ts; механизмы чтения мест — ниже.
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
	/** Текст тега перед версией; после проверки всегда строка, '' по умолчанию. */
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

/** Образ, тег которого следует версии; version — значение записи каталога, undefined — сверять не с чем. */
export interface ImageTarget {
	readonly image: string;
	readonly tagPrefix: string;
	readonly version: string | undefined;
}

/** Что читать сверх встроенных мест. */
export interface PinScan {
	readonly latest: boolean;
	readonly sites: readonly PinSite[];
	readonly images: readonly ImageTarget[];
}

export const NO_SCAN: PinScan = { latest: false, sites: [], images: [] };

/** Копия пина: версия пинованного инструмента, записанная в тексте файла. */
export interface PinCopy {
	/** Встроенные места дают имена PinnedTool, места из параметров — свои. */
	tool: string;
	/** Как записана: 1–3 числа через точку, без суффикса тега и без хэша; 'latest' — при scan.latest. */
	version: string;
	/** Номер строки, с 1. */
	line: number;
	/** Смещение начала версии в тексте. */
	start: number;
	/** Смещение конца заменяемого участка: у `pnpm@<версия>+<хэш>` включает хэш. */
	end: number;
	/** Версия без кавычек в YAML: число, которое парсер мог бы прочитать иначе. */
	plain: boolean;
	/** Только у тега образа: версия записи каталога вместо пина по tool; undefined — сверять не с чем. */
	catalog?: { target: string | undefined };
}

export interface PinChange {
	tool: string;
	line: number;
	from: string;
	to: string;
	/** Только у правки тега образа: цель — запись каталога, не пин. */
	follows?: 'catalog';
}

const VERSION = /^\d+(?:\.\d+){0,2}$/;
const DOCKER_IMAGE = /^(node|oven\/bun):(\d+(?:\.\d+){0,2})(?:-[A-Za-z0-9._-]+)?$/;
const DOCKER_IMAGE_LATEST = /^(node|oven\/bun):(\d+(?:\.\d+){0,2}|latest)(?:-[A-Za-z0-9._-]+)?$/;
const DOCKER_FROM = /^\s*FROM((?:\s+--[A-Za-z][\w-]*=\S*)*)\s+(\S+)/i;
// Перед `pnpm@` нет символа имени пакета; за версией и хэшем нет продолжения имени версии.
const PNPM_LITERAL = /(?<![\w@/.-])pnpm@(\d+(?:\.\d+){0,2})(\+[^\s"']*)?(?![\w.+-])/g;
const PNPM_LITERAL_LATEST = /(?<![\w@/.-])pnpm@(\d+(?:\.\d+){0,2}|latest)(\+[^\s"']*)?(?![\w.+-])/g;
// Версия установщика: 1–3 числа (или `latest`), за ней нет продолжения имени версии.
const INSTALLER_VERSION = /^(\d+(?:\.\d+){0,2})(?![\w.+-])/;
const INSTALLER_VERSION_LATEST = /^(\d+(?:\.\d+){0,2}|latest)(?![\w.+-])/;
const WORKFLOW_KEYS: Readonly<Record<string, PinnedTool>> = {
	'proto-version': 'proto',
	'node-version': 'node',
	'bun-version': 'bun',
};

/** Вид файла по пути от корня репозитория; undefined — в файле копии не ищутся. */
export function pinSiteKind(path: string): PinSiteKind | undefined {
	const name = path.slice(path.lastIndexOf('/') + 1);
	if (name === 'Dockerfile') return 'dockerfile';
	if (name.startsWith('Dockerfile.') && !name.endsWith('.dockerignore')) return 'dockerfile';
	if (name.endsWith('.Dockerfile') && name.length > '.Dockerfile'.length) return 'dockerfile';
	if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) return 'workflow';
	if (/^\.github\/actions\/(?:.+\/)?action\.ya?ml$/.test(path)) return 'workflow';
	return undefined;
}

// Литерал `<пакет>@<версия>` — те же границы, что у `pnpm@`: группы — `<пакет>@`, версия, хэш.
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
	// Тег образа каталога: образ целиком, префикс, 1–3 числа, необязательный суффикс; ни дайджеста, ни переменной.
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

// Копии с одним началом — одно место, названное дважды (встроенное и из параметров): берётся первая,
// иначе две правки одного участка испортили бы файл.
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

// Скаляр без кавычек или в кавычках, равный версии (или `latest`): откуда начать правку и как записан.
function versionScalar(
	value: unknown,
	text: string,
	latest: boolean,
): { version: string; start: number; plain: boolean } | undefined {
	if (!isScalar(value) || value.range === null || value.range === undefined) return undefined;
	if (value.type !== 'PLAIN' && value.type !== 'QUOTE_SINGLE' && value.type !== 'QUOTE_DOUBLE')
		return undefined;
	const source: unknown = value.source;
	if (typeof source !== 'string' || !(VERSION.test(source) || (latest && source === 'latest')))
		return undefined;
	const plain = value.type === 'PLAIN';
	const start = value.range[0] + (plain ? 0 : 1);
	// YAML-escape в двойных кавычках: `source` короче сырого текста, замена по смещениям испортила бы строку.
	if (text.slice(start, start + source.length) !== source) return undefined;
	return { version: source, start, plain };
}

// Конец первого вхождения адреса в строку, за которым пробел, кавычка, `|` или конец строки: адрес,
// который длиннее (`<адрес>.sig`, `<адрес>?v=2`), — другой адрес. -1 — вхождения нет.
function urlEnd(row: string, url: string): number {
	for (let at = row.indexOf(url); at !== -1; at = row.indexOf(url, at + 1)) {
		const end = at + url.length;
		if (end === row.length || /[\s"'|]/.test(row.charAt(end))) return end;
	}
	return -1;
}

// Копии из значения ключа `run`: строки, не начинающиеся с `#`, где после адреса установщика
// идёт `-- <версия>`. Смещения — в сыром тексте значения, в файле они сдвинуты на `base`.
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
			// Поиск ` -- ` обрывается на `&&`, `||` и `;`: за ними идёт уже другая команда.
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
	const lineOf = (start: number) => text.slice(0, start).split('\n').length;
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
						line: lineOf(found.start),
						start: found.start,
						end: found.start + found.version.length,
						plain: false,
					});
				}
				return;
			}
			// Ключ лежит прямо в карте под ключом `with`: шаг, composite action или вызов reusable workflow.
			const owner = path.at(-2);
			if (!isMap(path.at(-1)) || !isPair(owner)) return;
			if (!isScalar(owner.key) || owner.key.value !== 'with') return;
			const found = versionScalar(pair.value, text, latest);
			if (found === undefined) return;
			// Встроенное место раньше мест из параметров: у одной копии одно начало.
			const tools: string[] = Object.hasOwn(WORKFLOW_KEYS, key)
				? [WORKFLOW_KEYS[key] as string]
				: [];
			// Карта шага, которой принадлежит этот `with`: её `uses` называет action до первого `@`.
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
					line: lineOf(found.start),
					start: found.start,
					end: found.start + found.version.length,
					plain: found.plain,
				});
			}
		},
	});
	return uniqueByStart(copies);
}

/** Все копии в тексте, в порядке строк. */
export function pinCopies(kind: PinSiteKind, text: string, scan: PinScan = NO_SCAN): PinCopy[] {
	return kind === 'dockerfile' ? dockerfileCopies(text, scan) : workflowCopies(text, scan);
}

// `latest` — пин целиком; цифровая копия — пин, обрезанный до её точности.
function pinFor(found: string, pin: string): string | undefined {
	if (found !== 'latest') return alignToPin(found, pin);
	return /^\d+\.\d+\.\d+$/.test(pin) ? pin : undefined;
}

/** Пин, обрезанный до числа компонентов found; undefined — пин не вида N.N.N. */
export function alignToPin(found: string, pin: string): string | undefined {
	if (!/^\d+\.\d+\.\d+$/.test(pin)) return undefined;
	return pin.split('.').slice(0, found.split('.').length).join('.');
}

// Два числа без кавычек YAML читает числом: `26.10` стало бы `26.1`.
function needsQuotes(version: string): boolean {
	return version.split('.').length === 2 && String(Number(version)) !== version;
}

/** Текст с копиями, приведёнными к пинам. Ничего не разошлось — тот же text и пустой changes. */
export function rewritePinCopies(
	kind: PinSiteKind,
	text: string,
	pins: Readonly<Record<string, string | undefined>>,
	scan: PinScan = NO_SCAN,
): { text: string; changes: PinChange[] } {
	const changes: PinChange[] = [];
	const edits: { start: number; end: number; with: string }[] = [];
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
			with: copy.plain && needsQuotes(to) ? `'${to}'` : to,
		});
	}
	// С конца текста: смещения предыдущих копий не сдвигаются.
	let result = text;
	for (const edit of edits.toReversed()) {
		result = result.slice(0, edit.start) + edit.with + result.slice(edit.end);
	}
	return { text: result, changes };
}
