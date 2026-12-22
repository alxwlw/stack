import { isAlias } from 'yaml';

import type { Canon } from './canon.ts';
import { type CatalogRef, catalogRefs, mapOf, refsKnown, textOf } from './catalog-refs.ts';
import { type Drift, type Finding, isDrift } from './findings.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';
import { deletable } from './yaml-delete.ts';

// Запись каталога в файле настроек рабочей области репозитория, ссылки YAML сняты: version undefined — записи,
// файла или разобранного файла нет (пустое значение записи — тоже «нет»); shared — каталог (или весь `catalogs`)
// стоит ссылкой YAML, и записать в него нельзя: словарь лежит в другом месте файла.
function catalogEntry(
	repo: Repo,
	group: string,
	name: string,
): { version: string | undefined; shared: boolean } {
	const catalogs = repo.workspace?.get('catalogs', true);
	const catalog = mapOf(catalogs, repo)?.get(group, true);
	const version = textOf(mapOf(catalog, repo)?.get(name, true), repo);
	return { version, shared: isAlias(catalogs) || isAlias(catalog) };
}

// Нужна ли запись — ссылаются ли на неё; undefined — ссылка не нашлась, но разобрались не все package.json.
function isNeeded(
	repo: Repo,
	refs: readonly CatalogRef[],
	catalog: string,
	name: string,
): boolean | undefined {
	if (refs.some((ref) => ref.catalog === catalog && ref.name === name)) return true;
	return refsKnown(repo) ? false : undefined;
}

/** Что известно о записи каталога; undefined — неизвестно: нужный для ответа файл есть, но не разобрался. */
export interface CatalogState {
	present: boolean | undefined;
	needed: boolean | undefined;
}

export function catalogState(repo: Repo, catalog: string, name: string): CatalogState {
	const needed = isNeeded(repo, catalogRefs(repo), catalog, name);
	// Файл есть, но не разобрался: не прочитаны ни запись, ни ссылки его `overrides`.
	if (repo.workspace === undefined && repo.paths.has(WORKSPACE_FILE)) {
		return { present: undefined, needed: needed || undefined };
	}
	return { present: catalogEntry(repo, catalog, name).version !== undefined, needed };
}

// Один проход и один предикат для check и sync — см. planFiles. Запись канона нужна, пока на неё есть ссылка
// `catalog:<группа>`: нужная приводится к версии канона (под ссылкой YAML — находка без правки), ненужная
// удаляется, если это умеет deleteEntry.
function catalogFindings(repo: Repo, canon: Canon): (Finding | Drift)[] {
	// Документа нет: файла нет или он не разобрался (находка — в repo.unreadable).
	const doc = repo.workspace;
	if (doc === undefined) return [];
	const text = repo.files.get(WORKSPACE_FILE) as string;
	const refs = catalogRefs(repo);
	const out: (Finding | Drift)[] = [];
	for (const [group, entries] of Object.entries(canon.catalogs)) {
		for (const [name, version] of Object.entries(entries)) {
			// YAML разбирает `typescript: 7` и `26.1` как числа — сравниваем строками.
			const { version: from, shared } = catalogEntry(repo, group, name);
			const needed = isNeeded(repo, refs, group, name);
			const path = ['catalogs', group, name];
			const item = { target: path.join('.'), catalog: group, name };
			if (needed === true && from !== version) {
				const finding: Finding = {
					...item,
					code: from === undefined ? 'catalog-missing' : 'catalog-drift',
					message:
						from === undefined
							? `catalog entry missing: expected ${version}`
							: `${from} instead of ${version}`,
				};
				const fix = `catalog ${group}.${name}: ${from ?? '—'} → ${version}`;
				const change = { kind: 'yaml-set', file: WORKSPACE_FILE, path, value: version } as const;
				out.push(shared ? finding : { ...finding, fix, change });
			}
			if (needed === false && deletable(doc, text, path)) {
				out.push({
					...item,
					code: 'catalog-unused',
					message: `nothing takes ${name} from "catalog:${group}"`,
					fix: `catalog ${group}.${name}: ${from} → —`,
					change: { kind: 'yaml-delete', file: WORKSPACE_FILE, path },
				});
			}
		}
	}
	return out;
}

/** Расхождения каталогов, которые закрывает sync. */
export function planCatalogs(repo: Repo, canon: Canon): Drift[] {
	return catalogFindings(repo, canon).filter(isDrift);
}

/** Остальные: нужная запись каталога под ссылкой YAML — её правят руками. */
export function checkCatalogs(repo: Repo, canon: Canon): Finding[] {
	return catalogFindings(repo, canon).filter((f) => !isDrift(f));
}
