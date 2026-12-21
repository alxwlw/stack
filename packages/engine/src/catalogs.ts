import type { Canon } from './canon.ts';
import type { Drift } from './findings.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';

// doc.getIn() возвращает unknown: скаляр (обычный случай) или узел yaml-коллекции,
// если запись каталога сломана (не скаляр). String() на объекте даёт "[object Object]" —
// JSON.stringify честно показывает, что там на самом деле.
function displayValue(v: unknown): string {
	if (v == null) return String(v);
	if (typeof v === 'string') return v;
	if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return v.toString();
	return JSON.stringify(v);
}

// Версия записи каталога в файле настроек рабочей области репозитория; undefined — записи, файла или
// разобранного файла нет (пустое значение записи — тоже «нет»).
export function catalogEntry(repo: Repo, group: string, name: string): string | undefined {
	const current = repo.workspace?.getIn(['catalogs', group, name]);
	return current == null ? undefined : displayValue(current);
}

// Есть ли запись каталога: undefined — файл есть, но не разобрался, и состояние записи неизвестно.
export function catalogPresent(repo: Repo, group: string, name: string): boolean | undefined {
	if (repo.workspace === undefined) return repo.paths.has(WORKSPACE_FILE) ? undefined : false;
	return catalogEntry(repo, group, name) !== undefined;
}

// Один проход и один предикат для check и sync — см. planFiles.
export function planCatalogs(repo: Repo, canon: Canon): Drift[] {
	// Документа нет: файла нет или он не разобрался (находка — в repo.unreadable).
	const doc = repo.workspace;
	if (doc === undefined) return [];
	const plan: Drift[] = [];
	for (const [group, entries] of Object.entries(canon.catalogs)) {
		for (const [name, version] of Object.entries(entries)) {
			// YAML разбирает `typescript: 7` и `26.1` как числа — сравниваем строками.
			const from = catalogEntry(repo, group, name);
			if (from === version) continue;
			plan.push({
				code: from == null ? 'catalog-missing' : 'catalog-drift',
				target: `catalogs.${group}.${name}`,
				message:
					from == null
						? `catalog entry missing: expected ${version}`
						: `${from} instead of ${version}`,
				catalog: group,
				name,
				fix: `catalog ${group}.${name}: ${from ?? '—'} → ${version}`,
				change: {
					kind: 'yaml-set',
					file: WORKSPACE_FILE,
					path: ['catalogs', group, name],
					value: version,
				},
			});
		}
	}
	return plan;
}
