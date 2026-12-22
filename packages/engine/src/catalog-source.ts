import type { Canon } from './canon.ts';
import { pairFindings } from './catalog-moves.ts';
import { canonGroups, catalogRef, orList, overrideEntries, rootSpec } from './catalog-refs.ts';
import type { Exception } from './exceptions.ts';
import { type Finding, isDrift } from './findings.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';

// Годится ли значение записи `overrides` для пакета канона из групп `own`: ссылка на его группу, версия канона
// или `workspace:…`.
function fits(value: string, name: string, own: readonly string[], canon: Canon): boolean {
	if (value.startsWith('workspace:')) return true;
	const catalog = catalogRef(value);
	if (catalog !== undefined) return own.includes(catalog);
	return own.some((group) => String(canon.catalogs[group]?.[name]) === value);
}

// Запись `overrides` с ключом — именем пакета канона. Годится то, что принимает fits, и `$<то же имя>`,
// когда значение из корневого package.json само проходит fits (pnpm читает `$имя` через него).
function overrideFinding(
	file: string,
	path: string,
	name: string,
	value: string,
	repo: Repo,
	canon: Canon,
	groups: ReadonlyMap<string, readonly string[]>,
): Finding | undefined {
	const own = groups.get(name);
	if (own === undefined || fits(value, name, own, canon)) return undefined;
	let via = '';
	if (value === `$${name}`) {
		const spec = rootSpec(repo, name);
		if (spec !== undefined) {
			if (fits(spec, name, own, canon)) return undefined;
			via = ` ("${spec}" in package.json)`;
		}
	}
	return {
		code: 'catalog-source',
		target: `${file}:${path}.${name}`,
		message: `overrides set ${name} to "${value}"${via} instead of ${orList(own.map((g) => `catalog:${g}`))}`,
		file,
	};
}

// Записи `overrides`. Ключи не из имён пакетов канона (`родитель>пакет`, `пакет@версия`) не читаются: по ним
// в таблице групп нет записи.
function checkOverrides(
	repo: Repo,
	canon: Canon,
	groups: ReadonlyMap<string, readonly string[]>,
): Finding[] {
	return overrideEntries(repo).flatMap(({ file, path, key, value }) => {
		const found = overrideFinding(file, path, key, value, repo, canon, groups);
		return found === undefined ? [] : [found];
	});
}

/**
 * Пакеты канона, взятые не из каталога канона, которые правят руками: пары, которые sync не переводит (ссылки в
 * package.json и записи чужих каталогов), затем `overrides`. Переводимые пары отдаёт planCatalogMoves.
 */
export function checkCatalogSource(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Finding[] {
	if (!repo.paths.has(WORKSPACE_FILE)) return [];
	return [
		...pairFindings(repo, canon, exceptions).filter((f) => !isDrift(f)),
		...checkOverrides(repo, canon, canonGroups(canon)),
	];
}
