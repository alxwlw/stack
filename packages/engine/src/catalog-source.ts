import { isMap, isScalar, type YAMLMap } from 'yaml';

import type { Canon } from './canon.ts';
import { canonGroups, catalogRef, mapOf, orList, overrideEntries, textOf } from './catalog-refs.ts';
import type { Finding } from './findings.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';

// Ссылки `catalog:…` в dependencies и devDependencies на пакет канона не из его группы.
function checkRefs(repo: Repo, groups: ReadonlyMap<string, readonly string[]>): Finding[] {
	const findings: Finding[] = [];
	for (const [file, pkg] of repo.packages) {
		for (const section of ['dependencies', 'devDependencies'] as const) {
			const deps: unknown = pkg[section];
			if (typeof deps !== 'object' || deps === null) continue;
			for (const [name, spec] of Object.entries(deps)) {
				if (typeof spec !== 'string') continue;
				const catalog = catalogRef(spec);
				const own = groups.get(name);
				if (catalog === undefined || own === undefined || own.includes(catalog)) continue;
				findings.push({
					code: 'catalog-source',
					target: `${file}:${name}`,
					message: `${name} is declared as "${spec}" instead of ${orList(own.map((g) => `catalog:${g}`))}`,
					catalog,
					name,
				});
			}
		}
	}
	return findings;
}

// Записи `catalog` (каталог `default`), затем `catalogs.<имя>` в порядке файла.
function catalogsOf(repo: Repo): [string, YAMLMap][] {
	const doc = repo.workspace;
	if (doc === undefined || !isMap(doc.contents)) return [];
	const out: [string, YAMLMap][] = [];
	const single = mapOf(doc.get('catalog', true), repo);
	if (single !== undefined) out.push(['default', single]);
	const many = mapOf(doc.get('catalogs', true), repo);
	if (many !== undefined) {
		for (const pair of many.items) {
			const group = mapOf(pair.value, repo);
			if (group !== undefined && isScalar(pair.key)) out.push([String(pair.key.value), group]);
		}
	}
	return out;
}

// Записи пакетов канона в каталогах, которых канон для них не называет.
function checkEntries(repo: Repo, groups: ReadonlyMap<string, readonly string[]>): Finding[] {
	const findings: Finding[] = [];
	for (const [catalog, node] of catalogsOf(repo)) {
		for (const pair of node.items) {
			if (!isScalar(pair.key)) continue;
			const name = String(pair.key.value);
			const own = groups.get(name);
			if (own === undefined || own.includes(catalog)) continue;
			const version = textOf(pair.value, repo);
			if (version === undefined) continue;
			findings.push({
				code: 'catalog-source',
				target: `catalogs.${catalog}.${name}`,
				message: `${name} ${version} is also an entry of catalog "${catalog}": the canon keeps it in ${orList(own)}`,
				catalog,
				name,
			});
		}
	}
	return findings;
}

// Годится ли значение записи `overrides` для пакета канона из групп `own`: ссылка на его группу, версия канона
// или `workspace:…`.
function fits(value: string, name: string, own: readonly string[], canon: Canon): boolean {
	if (value.startsWith('workspace:')) return true;
	const catalog = catalogRef(value);
	if (catalog !== undefined) return own.includes(catalog);
	return own.some((group) => String(canon.catalogs[group]?.[name]) === value);
}

// Версия пакета в корневом package.json, которую pnpm подставит вместо `$имя`; undefined — не объявлен строкой.
function rootSpec(repo: Repo, name: string): string | undefined {
	const root = repo.packages.get('package.json');
	// Порядок pnpm: optionalDependencies, dependencies, devDependencies.
	for (const deps of [root?.optionalDependencies, root?.dependencies, root?.devDependencies]) {
		const spec: unknown =
			typeof deps === 'object' && deps !== null ? Reflect.get(deps, name) : undefined;
		if (typeof spec === 'string') return spec;
	}
	return undefined;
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

/** Пакеты канона, взятые не из каталога канона: ссылки в package.json, записи чужих каталогов, затем `overrides`. */
export function checkCatalogSource(repo: Repo, canon: Canon): Finding[] {
	if (!repo.paths.has(WORKSPACE_FILE)) return [];
	const groups = canonGroups(canon);
	return [
		...checkRefs(repo, groups),
		...checkEntries(repo, groups),
		...checkOverrides(repo, canon, groups),
	];
}
