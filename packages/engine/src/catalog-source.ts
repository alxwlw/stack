import { isAlias, isMap, isScalar, type Node } from 'yaml';

import type { Canon } from './canon.ts';
import { displayValue } from './catalogs.ts';
import type { Finding } from './findings.ts';
import { type Repo, WORKSPACE_FILE } from './repo.ts';

/** Имя каталога в ссылке `catalog:<имя>` (пустое — `default`, пробелы сняты); undefined — не ссылка на каталог. */
function catalogRef(spec: string): string | undefined {
	if (!spec.startsWith('catalog:')) return undefined;
	return spec.slice('catalog:'.length).trim() || 'default';
}

/** Имя пакета → группы канона, в чьих каталогах он лежит, в порядке canon.catalogs. */
function canonGroups(canon: Canon): ReadonlyMap<string, readonly string[]> {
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

const orList = (items: readonly string[]): string => items.map((s) => `"${s}"`).join(' or ');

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

// Узел под ссылкой YAML; ссылка на несуществующий якорь и не словарь — undefined.
function mapOf(node: unknown, repo: Repo): Node | undefined {
	const doc = repo.workspace;
	if (doc === undefined) return undefined;
	let at = node;
	if (isAlias(at)) at = at.resolve(doc);
	return isMap(at) ? at : undefined;
}

function textOf(node: unknown, repo: Repo): string | undefined {
	let at = node;
	if (isAlias(at) && repo.workspace !== undefined) at = at.resolve(repo.workspace);
	if (isScalar(at)) return at.value == null ? undefined : displayValue(at.value);
	if (at === undefined || at === null || typeof at !== 'object') return undefined;
	try {
		const value: unknown = (at as { toJS: (doc?: unknown) => unknown }).toJS(repo.workspace);
		return value == null ? undefined : displayValue(value);
	} catch {
		return undefined;
	}
}

// Записи `catalog` (каталог `default`), затем `catalogs.<имя>` в порядке файла.
function catalogsOf(repo: Repo): [string, Node][] {
	const doc = repo.workspace;
	if (doc === undefined || !isMap(doc.contents)) return [];
	const out: [string, Node][] = [];
	const single = mapOf(doc.get('catalog', true), repo);
	if (single !== undefined) out.push(['default', single]);
	const many = mapOf(doc.get('catalogs', true), repo);
	if (isMap(many)) {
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
		if (!isMap(node)) continue;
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

/** Пакеты канона, взятые не из каталога канона: ссылки в package.json, затем записи чужих каталогов. */
export function checkCatalogSource(repo: Repo, canon: Canon): Finding[] {
	if (!repo.paths.has(WORKSPACE_FILE)) return [];
	const groups = canonGroups(canon);
	return [...checkRefs(repo, groups), ...checkEntries(repo, groups)];
}
