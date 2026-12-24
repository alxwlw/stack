import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type CanonPackage, checkCanonManifest } from './canon-package.ts';
import { type CanonSettings, checkSettings } from './canon-settings.ts';
import { type Profile, type StackConfig, StackConfigError } from './config.ts';
import { ownPackages, type StackManifest } from './own-packages.ts';
import type { Wanted } from './registry.ts';
import { GROUP_PINS, RULE_GROUPS, RULE_NAMES, RULE_PINS, type RuleGroup } from './rule-settings.ts';

export const SYNC_STRATEGIES = ['verbatim', 'create-if-absent'] as const;
export type SyncStrategy = (typeof SYNC_STRATEGIES)[number];

export interface CanonFile {
	src: string;
	dest: string;
	appliesTo: Profile[];
	strategy?: SyncStrategy;
	/** Группа, включаемая через `with` в файле настроек потребителя. Без группы файл обязателен всем. */
	group?: string;
	/** Для create-if-absent: другие пути, любой из которых тоже закрывает засев (у конфига несколько законных имён). */
	satisfiedBy?: string[];
}

// Ключи записи manifest: Record<keyof CanonFile, true> не даёт полю без ключа и ключу без поля пройти tsc.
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

// Нарушение manifest — дефект пакета, а не потребителя: обычная Error, не StackConfigError.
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
		if (strategy !== 'create-if-absent')
			return bad('"satisfiedBy" needs strategy "create-if-absent"');
		if (
			!Array.isArray(satisfiedBy) ||
			satisfiedBy.length === 0 ||
			!satisfiedBy.every(isNonEmptyString)
		) {
			return bad('"satisfiedBy" must be a non-empty array of non-empty strings');
		}
		file.satisfiedBy = satisfiedBy;
	}
	return file;
}

// Manifest целиком, до чтения первого src. Среди записей одного Profile dest не повторяется
// (group не учитывается: группы выбирает потребитель, любые две рано или поздно включат вместе).
function checkManifest(raw: unknown, known: readonly string[]): CanonFile[] {
	const files = isRecord(raw) ? raw.files : undefined;
	if (!Array.isArray(files)) throw new Error('canon manifest: "files" must be an array');
	const entries = (files as unknown[]).map((entry, index) => checkEntry(entry, index, known));
	// Ruling 33: план напишет оба файла, применитель оставит последний, и следующий план вечно
	// видит дрейф по проигравшей записи.
	for (const profile of known) {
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

// Канон одного прогона как значение: уже отфильтрован под профиль и группы, содержимое файлов
// прочитано, пины — из .prototools канона, если он его пишет. Правила и план принимают его и не знают, где лежит каталог.
export interface Canon {
	/** Имена и тексты канона: профили, файл настроек, команда, образцы своих пакетов, тексты sync-PR, группы правил (`groups`, `deprecatedGroups`) и включённые правила с параметрами (`rules`). */
	settings: CanonSettings;
	files: { dest: string; content: string; strategy?: SyncStrategy; satisfiedBy?: string[] }[];
	catalogs: CanonCatalogs;
	pins: Pins;
	/** Группы правил, которые канон предлагает (`settings.groups`) и потребитель включил через with, в порядке RULE_GROUPS. */
	rules: RuleGroup[];
	/** Свои пакеты: приходят потребителю с каноном, прямо или зависимостью пакета канона. */
	ownPackages: readonly Wanted[];
}

// Пины инструментов из .prototools канона; канон без этой записи пинов не имеет.
export type Pins = Readonly<Record<string, string>>;

// Пин, который правило обязано иметь: после проверки в readCanonSource его отсутствие недостижимо,
// но читатель не должен молча сравнивать с undefined.
export function pinOf(pins: Pins, tool: string): string {
	const pin = pins[tool];
	if (pin === undefined) throw new Error(`canon has no ${tool} pin`);
	return pin;
}

// Файловые и каталожные группы канона; устаревшие и предлагаемые группы правил — в его настройках.
export interface CanonGroups {
	files: string[];
	catalogs: string[];
}

// canon/ как значение: все записи манифеста с содержимым, каталоги и имена групп. Читается один раз;
// выбор под профиль и with — чистый шаг canonFor.
export interface CanonSource {
	settings: CanonSettings;
	entries: readonly (CanonFile & { content: string })[];
	catalogs: CanonCatalogs;
	groups: CanonGroups;
	/** package.json пакета канона: его зависимости — свои пакеты, пришедшие транзитивно. */
	manifest: StackManifest;
}

// settings.json читается и проверяется первым: ошибка разбора называет файл, а не голый SyntaxError.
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

// Правило и группа с пинами требуют, чтобы в каждом профиле канон писал .prototools вне группы (иначе пины
// зависели бы от with) и чтобы в нём были названные пины. Порядок: RULE_NAMES, затем RULE_GROUPS, профили —
// по настройкам; первое нарушение — ошибка.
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

// Образ следует записи каталога: группа и запись должны лежать в catalogs.json, иначе опечатка молча
// выключила бы проверку образа.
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

// Единственное место, где canon/ читается с диска: manifest.json, settings.json и catalogs.json по разу,
// каждый src по разу; package.json пакета канона приходит разобранным в pkg.manifest и проверяется последним.
// Имена групп: файловые — поле group манифеста, каталожные — ключи catalogs.json кроме dev; устаревшие и
// предлагаемые группы правил — `deprecatedGroups` и `groups` настроек.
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

// Все имена, допустимые в `with`: файловые, каталожные, устаревшие и группы правил — без повторов,
// по алфавиту.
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

// Единственный предикат выбора: запись приходит в канон профиля, если профиль в appliesTo, а группа
// (если есть) включена через with. Им же пользуются гварды тестов, у которых нет права на свою копию.
export function selectEntries(source: CanonSource, cfg: StackConfig): CanonSource['entries'] {
	return source.entries.filter(
		(f) => f.appliesTo.includes(cfg.profile) && (f.group == null || cfg.with.includes(f.group)),
	);
}

// Чистый шаг от источника к Canon: проверка групп, выбор записей, каталоги, пины, группы правил.
// Диск не трогает.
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
	// Пины — из записи .prototools, выбранной под профиль; что они есть там, где их требуют правила
	// (RULE_PINS, GROUP_PINS), проверил readCanonSource. Канон без .prototools пинов не имеет.
	const prototools = files.find((f) => f.dest === '.prototools');
	const pins = prototools ? parsePins(prototools.content) : {};
	// Группа правил включена, если канон её предлагает и потребитель назвал в with.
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

// Строковые значения верхнего уровня .prototools; таблица [plugins] и нестроковые значения — не пины.
export function parsePins(prototools: string): Record<string, string> {
	const parsed = Bun.TOML.parse(prototools) as Record<string, unknown>;
	return Object.fromEntries(
		Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'),
	);
}
