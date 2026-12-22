import type { Canon } from './canon.ts';
import { refsAfterMoves } from './catalog-moves.ts';
import { catalogEntry, type CatalogRef, catalogRefs, refsKnown } from './catalog-refs.ts';
import type { Exception } from './exceptions.ts';
import { type Drift, type Finding, isDrift } from './findings.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';
import { deletable } from './yaml-delete.ts';

// Ссылки, по которым нужны записи канона, — какими они станут после этого же sync: правило catalog-source включено —
// с переводом пар, выключено — как написаны. Одни на прогон для check, sync и тега образа.
function refsAfterSync(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): readonly CatalogRef[] {
	const moved = canon.settings.rules['catalog-source'] !== undefined;
	return moved ? refsAfterMoves(repo, canon, exceptions) : catalogRefs(repo);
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

export function catalogState(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
	{ catalog, name }: { catalog: string; name: string },
): CatalogState {
	const needed = isNeeded(repo, refsAfterSync(repo, canon, exceptions), catalog, name);
	// Файл есть, но не разобрался: не прочитаны ни запись, ни ссылки его `overrides`.
	if (repo.workspace === undefined && repo.paths.has(WORKSPACE_FILE)) {
		return { present: undefined, needed: needed || undefined };
	}
	return { present: catalogEntry(repo, catalog, name).version !== undefined, needed };
}

// Один проход и один предикат для check и sync — см. planFiles. Запись канона нужна, пока на неё есть ссылка
// `catalog:<группа>`: нужная приводится к версии канона (под ссылкой YAML — находка без правки), ненужная
// удаляется, если это умеет deleteEntry.
function catalogFindings(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): (Finding | Drift)[] {
	// Документа нет: файла нет или он не разобрался (находка — в repo.unreadable).
	const doc = repo.workspace;
	if (doc === undefined) return [];
	const text = repo.files.get(WORKSPACE_FILE) as string;
	const refs = refsAfterSync(repo, canon, exceptions);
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
export function planCatalogs(repo: Repo, canon: Canon, exceptions: readonly Exception[]): Drift[] {
	return catalogFindings(repo, canon, exceptions).filter(isDrift);
}

/** Остальные: нужная запись каталога под ссылкой YAML — её правят руками. */
export function checkCatalogs(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Finding[] {
	return catalogFindings(repo, canon, exceptions).filter((f) => !isDrift(f));
}
