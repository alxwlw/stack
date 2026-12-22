// Чтение каталогов репозитория: ссылки `catalog:<имя>` в разделах зависимостей package.json и в `overrides`, записи
// каталогов pnpm-workspace.yaml. По ним решается, нужна ли запись каталога канона (catalogs.ts), откуда взят пакет
// канона (catalog-source.ts) и переводится ли он в каталог канона (catalog-moves.ts).
import { isAlias, isMap, isNode, isScalar, type YAMLMap } from 'yaml';

import type { Canon } from './canon.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';

/** Разделы package.json, в которых ссылка `catalog:<имя>` берёт запись каталога. */
export const DEP_SECTIONS = [
	'dependencies',
	'devDependencies',
	'peerDependencies',
	'optionalDependencies',
] as const;

export interface CatalogRef {
	catalog: string;
	name: string;
	file: string;
	/** Раздел package.json или `overrides` (pnpm-workspace.yaml либо `pnpm.overrides` корневого package.json). */
	section: (typeof DEP_SECTIONS)[number] | 'overrides';
}

/** Имя каталога в ссылке `catalog:<имя>` (пустое — `default`, пробелы сняты); undefined — не ссылка на каталог. */
export function catalogRef(spec: string): string | undefined {
	if (!spec.startsWith('catalog:')) return undefined;
	return spec.slice('catalog:'.length).trim() || 'default';
}

/** Имя пакета → группы канона, в чьих каталогах он лежит, в порядке canon.catalogs. */
export function canonGroups(canon: Canon): ReadonlyMap<string, readonly string[]> {
	const groups = new Map<string, string[]>();
	for (const [group, entries] of Object.entries(canon.catalogs)) {
		for (const name of Object.keys(entries)) {
			const known = groups.get(name);
			if (known === undefined) groups.set(name, [group]);
			else known.push(group);
		}
	}
	return groups;
}

export const orList = (items: readonly string[]): string => items.map((s) => `"${s}"`).join(' or ');

// doc.getIn() возвращает unknown: скаляр (обычный случай) или узел yaml-коллекции,
// если запись каталога сломана (не скаляр). String() на объекте даёт "[object Object]" —
// JSON.stringify честно показывает, что там на самом деле.
export function displayValue(v: unknown): string {
	if (v == null) return String(v);
	if (typeof v === 'string') return v;
	if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return v.toString();
	return JSON.stringify(v);
}

// Словарь под ссылкой YAML; ссылка на несуществующий якорь и не словарь — undefined.
export function mapOf(node: unknown, repo: Repo): YAMLMap | undefined {
	const doc = repo.workspace;
	if (doc === undefined) return undefined;
	const at = isAlias(node) ? node.resolve(doc) : node;
	return isMap(at) ? at : undefined;
}

// Текст значения узла для сообщения; пусто (null) — undefined, как у записи без значения.
export function textOf(node: unknown, repo: Repo): string | undefined {
	const doc = repo.workspace;
	const at = isAlias(node) && doc !== undefined ? node.resolve(doc) : node;
	if (isScalar(at)) return at.value == null ? undefined : displayValue(at.value);
	if (!isNode(at) || doc === undefined) return undefined;
	try {
		const value: unknown = at.toJS(doc);
		return value == null ? undefined : displayValue(value);
	} catch {
		return undefined;
	}
}

/**
 * Запись каталога в pnpm-workspace.yaml, ссылки YAML сняты: version undefined — записи, файла или разобранного файла
 * нет (пустое значение записи — тоже «нет»); shared — каталог (или весь `catalogs`) стоит ссылкой YAML, и записать в
 * него нельзя: словарь лежит в другом месте файла.
 */
export function catalogEntry(
	repo: Repo,
	group: string,
	name: string,
): { version: string | undefined; shared: boolean } {
	const catalogs = repo.workspace?.get('catalogs', true);
	const catalog = mapOf(catalogs, repo)?.get(group, true);
	const version = textOf(mapOf(catalog, repo)?.get(name, true), repo);
	return { version, shared: isAlias(catalogs) || isAlias(catalog) };
}

/** Запись `overrides`: ключ как написан и текст значения; записи без значения в списке нет. */
export interface OverrideEntry {
	file: string;
	path: 'overrides' | 'pnpm.overrides';
	key: string;
	value: string;
}

/** Записи `overrides` в pnpm-workspace.yaml, затем `pnpm.overrides` корневого package.json. */
export function overrideEntries(repo: Repo): OverrideEntry[] {
	const out: OverrideEntry[] = [];
	const doc = repo.workspace;
	if (doc !== undefined && isMap(doc.contents)) {
		const node = mapOf(doc.get('overrides', true), repo);
		for (const pair of node?.items ?? []) {
			const value = textOf(pair.value, repo);
			if (!isScalar(pair.key) || value === undefined) continue;
			out.push({ file: WORKSPACE_FILE, path: 'overrides', key: String(pair.key.value), value });
		}
	}
	const pnpm: unknown = repo.packages.get('package.json')?.pnpm;
	const overrides: unknown =
		typeof pnpm === 'object' && pnpm !== null ? Reflect.get(pnpm, 'overrides') : undefined;
	if (typeof overrides === 'object' && overrides !== null) {
		for (const [key, value] of Object.entries(overrides)) {
			if (value == null) continue;
			out.push({ file: 'package.json', path: 'pnpm.overrides', key, value: displayValue(value) });
		}
	}
	return out;
}

/** Версия пакета в корневом package.json, которую pnpm подставит вместо `$имя`; undefined — не объявлен строкой. */
export function rootSpec(repo: Repo, name: string): string | undefined {
	const root = repo.packages.get('package.json');
	// Порядок pnpm: optionalDependencies, dependencies, devDependencies.
	for (const deps of [root?.optionalDependencies, root?.dependencies, root?.devDependencies]) {
		const spec: unknown =
			typeof deps === 'object' && deps !== null ? Reflect.get(deps, name) : undefined;
		if (typeof spec === 'string') return spec;
	}
	return undefined;
}

// Имя пакета, версию которого меняет ключ `overrides`: `родитель>пакет`, `пакет@диапазон`. Разделитель — `>`,
// перед которым нет пробела, `|` или `@` (там он — часть диапазона): так делит ключ pnpm.
export function overrideName(key: string): string {
	const at = key.search(/[^ |@]>/);
	const target = at < 0 ? key : key.slice(at + 2);
	// С единицы: `@` в начале — область имени, а не версия.
	const version = target.indexOf('@', 1);
	return version < 0 ? target : target.slice(0, version);
}

/** Ссылки всех разобранных package.json в порядке repo.packages, затем overrides. */
export function catalogRefs(repo: Repo): CatalogRef[] {
	const refs: CatalogRef[] = [];
	for (const [file, pkg] of repo.packages) {
		for (const section of DEP_SECTIONS) {
			for (const [name, spec] of Object.entries((pkg[section] ?? {}) as Record<string, unknown>)) {
				const catalog = typeof spec === 'string' ? catalogRef(spec) : undefined;
				if (catalog !== undefined) refs.push({ catalog, name, file, section });
			}
		}
	}
	for (const { file, key, value } of overrideEntries(repo)) {
		const catalog = catalogRef(value);
		if (catalog === undefined) continue;
		refs.push({ catalog, name: overrideName(key), file, section: 'overrides' });
	}
	return refs;
}

/** Все package.json разобрались: только тогда известно, что ссылки нет. */
export function refsKnown(repo: Repo): boolean {
	return !repo.unreadable.some((f) => /(^|\/)package\.json$/.test(f.target));
}
