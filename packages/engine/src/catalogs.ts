import type { Canon } from './canon.ts';
import { type CatalogRef, catalogRefs, displayValue, refsKnown } from './catalog-refs.ts';
import type { Drift } from './findings.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';
import { deletable } from './yaml-delete.ts';

// Версия записи каталога в файле настроек рабочей области репозитория; undefined — записи, файла или
// разобранного файла нет (пустое значение записи — тоже «нет»).
function catalogEntry(repo: Repo, group: string, name: string): string | undefined {
	const current = repo.workspace?.getIn(['catalogs', group, name]);
	return current == null ? undefined : displayValue(current);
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
	return { present: catalogEntry(repo, catalog, name) !== undefined, needed };
}

// Один проход и один предикат для check и sync — см. planFiles. Запись канона нужна, пока на неё есть ссылка
// `catalog:<группа>`: нужная приводится к версии канона, ненужная удаляется, если это умеет deleteEntry.
export function planCatalogs(repo: Repo, canon: Canon): Drift[] {
	// Документа нет: файла нет или он не разобрался (находка — в repo.unreadable).
	const doc = repo.workspace;
	if (doc === undefined) return [];
	const text = repo.files.get(WORKSPACE_FILE) as string;
	const refs = catalogRefs(repo);
	const plan: Drift[] = [];
	for (const [group, entries] of Object.entries(canon.catalogs)) {
		for (const [name, version] of Object.entries(entries)) {
			// YAML разбирает `typescript: 7` и `26.1` как числа — сравниваем строками.
			const from = catalogEntry(repo, group, name);
			const needed = isNeeded(repo, refs, group, name);
			const path = ['catalogs', group, name];
			const item = { target: path.join('.'), catalog: group, name };
			if (needed === true && from !== version) {
				plan.push({
					...item,
					code: from === undefined ? 'catalog-missing' : 'catalog-drift',
					message:
						from === undefined
							? `catalog entry missing: expected ${version}`
							: `${from} instead of ${version}`,
					fix: `catalog ${group}.${name}: ${from ?? '—'} → ${version}`,
					change: { kind: 'yaml-set', file: WORKSPACE_FILE, path, value: version },
				});
			}
			if (needed === false && from !== undefined && deletable(doc, text, path)) {
				plan.push({
					...item,
					code: 'catalog-unused',
					message: `nothing takes ${name} from "catalog:${group}"`,
					fix: `catalog ${group}.${name}: ${from} → —`,
					change: { kind: 'yaml-delete', file: WORKSPACE_FILE, path },
				});
			}
		}
	}
	return plan;
}
