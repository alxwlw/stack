// The release of a repository with a canon: the version tag, the lockstep version of packages/*, publishing and
// the wait for the registry. Imports only `node:*` and engine files that do the same: the jobs that hold a key run
// without installing dependencies.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { COMMAND_NAME } from './names.ts';
import { jobNpmrc, type Npmrc, type RegistryTarget } from './npmrc.ts';
import { npmRegistryReader, type Registry, type WaitOptions, waitVisible } from './registry.ts';

export const SEMVER_RE = /^\d+\.\d+\.\d+(-[\w.]+)?$/;

/**
 * The version of a release tag: `v1.2.3` or `1.2.3`. A workflow gets the NAME of the tag, and a package of the
 * version `v1.2.3` does not exist. Anything else is thrown, not sent on.
 */
export function stripTagPrefix(tag: string): string {
	const version = tag.startsWith('v') ? tag.slice(1) : tag;
	if (!SEMVER_RE.test(version)) {
		throw new Error(`not a version tag: "${tag}"`);
	}
	return version;
}

export interface ReleasePackage {
	/** The directory name under `packages/`. */
	dir: string;
	name: string;
	version: string;
	/** `private !== true`: a private package does not go to a registry. */
	published: boolean;
	/** `publishConfig.registry`: the registry the package goes to instead of npm. */
	registry?: string;
	/** The names in `dependencies`, `peerDependencies` and `optionalDependencies`: what an install of it needs. */
	needs: string[];
}

/** The packages of `packages/*` with a `package.json`, alphabetically: a new one is part of the release by itself. */
export function releasePackages(root: string): ReleasePackage[] {
	// A file in packages/ is dropped by existsSync itself: `<file>/package.json` does not exist.
	return readdirSync(join(root, 'packages'))
		.filter((dir) => existsSync(join(root, 'packages', dir, 'package.json')))
		.sort()
		.map((dir) => {
			const data = JSON.parse(
				readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'),
			) as {
				name?: unknown;
				version?: unknown;
				private?: unknown;
				publishConfig?: { registry?: unknown };
			} & Partial<Record<(typeof DEP_FIELDS)[number], Record<string, string>>>;
			const registry = data.publishConfig?.registry;
			// Not ignored: a package meant for a closed registry would go to npm, public.
			if (
				registry !== undefined &&
				(typeof registry !== 'string' || !/^https?:\/\//.test(registry))
			) {
				throw new Error(
					`packages/${dir}/package.json: "publishConfig.registry" must be an http(s) URL`,
				);
			}
			return {
				dir,
				name: String(data.name),
				version: String(data.version),
				published: data.private !== true,
				...(registry === undefined ? {} : { registry }),
				needs: DEP_FIELDS.filter((field) => field !== 'devDependencies').flatMap((field) =>
					Object.keys(data[field] ?? {}),
				),
			};
		});
}

/** The registry port with publishing: reading is registry.ts, `publish` is npm. A fake in tests. */
export interface Publisher extends Registry {
	publish(pkg: ReleasePackage): Promise<void>;
}

/** The arguments of `npm publish`: provenance and public access are npm's, another registry gets neither. */
export function publishArgs(pkg: ReleasePackage): string[] {
	return pkg.registry === undefined
		? ['publish', '--provenance', '--access', 'public']
		: ['publish'];
}

/** Where each package is looked for and waited for, and with what token: where `npm publish` sends it. */
export function publishTargets(
	pkgs: readonly ReleasePackage[],
	npmrc: Npmrc,
): (name: string) => RegistryTarget {
	return (name) => {
		const registry = pkgs.find((p) => p.name === name)?.registry;
		if (registry === undefined) return npmrc.forPackage(name);
		const target = npmrc.forUrl(registry);
		// npm takes the registry of a scope from the npmrc over "publishConfig.registry".
		const scoped = npmrc.scopeRegistry(name);
		if (scoped !== undefined && scoped !== target.url) {
			throw new Error(
				`${name}: "publishConfig.registry" is ${target.url}, but the npmrc of the job gives its scope ${scoped}, and npm would publish there`,
			);
		}
		return target;
	};
}

export interface PublisherInput {
	npm: string; // the absolute path to the npm CLI
	root: string;
	env: NodeJS.ProcessEnv;
	pkgs: readonly ReleasePackage[];
}

export function npmRegistry(
	{ npm, root, env, pkgs }: PublisherInput,
	timeoutMs = 30_000,
): Publisher {
	// The npmrc is read when a package is asked for, as `npm publish` reads it.
	const reader = npmRegistryReader((name) => publishTargets(pkgs, jobNpmrc(env))(name), timeoutMs);
	return {
		has: (name, version) => reader.has(name, version),
		served: (name, version) => reader.served(name, version),
		publish(pkg) {
			const r = spawnSync('node', [npm, ...publishArgs(pkg)], {
				cwd: join(root, 'packages', pkg.dir),
				env,
				stdio: 'inherit',
			});
			return r.status === 0
				? Promise.resolve()
				: Promise.reject(new Error(`npm publish ${pkg.dir} exited with code ${String(r.status)}`));
		},
	};
}

/**
 * The order of publishing: a package comes after every package of the repository it needs, directly or through
 * others, so a release that stops half way leaves no version that cannot be installed. Otherwise the order of `pkgs`
 * stays. Packages that need each other have no such order: each still comes once.
 */
export function publishOrder(pkgs: ReleasePackage[]): ReleasePackage[] {
	const byName = new Map(pkgs.map((p) => [p.name, p]));
	const reach = (from: ReleasePackage): Set<ReleasePackage> => {
		const found = new Set<ReleasePackage>();
		const walk = [from];
		// The array grows while it is walked.
		for (const pkg of walk) {
			for (const name of pkg.needs) {
				const needed = byName.get(name);
				if (needed !== undefined && !found.has(needed)) {
					found.add(needed);
					walk.push(needed);
				}
			}
		}
		return found;
	};
	const left = new Map(pkgs.map((p) => [p, reach(p)]));
	const order: ReleasePackage[] = [];
	while (left.size > 0) {
		// The first one that waits for nothing: what it still needs, if anything, needs it back.
		for (const [pkg, needed] of left) {
			if ([...needed].every((other) => left.get(other)?.has(pkg) ?? true)) {
				order.push(pkg);
				left.delete(pkg);
				break;
			}
		}
	}
	return order;
}

/** Publishes the `published` packages in `publishOrder`; skips a version the registry already has (a rerun of the tag). */
export async function publishAll(
	pkgs: ReleasePackage[],
	registry: Publisher,
): Promise<{ published: string[]; skipped: string[] }> {
	const published: string[] = [];
	const skipped: string[] = [];
	for (const pkg of publishOrder(pkgs).filter((p) => p.published)) {
		if (await registry.has(pkg.name, pkg.version)) {
			console.log(`${pkg.name}@${pkg.version} is already in the registry — skipping`);
			skipped.push(pkg.name);
			continue;
		}
		await registry.publish(pkg);
		published.push(pkg.name);
	}
	return { published, skipped };
}

/** How long to wait for the registry after publishing; a test compares docs/release.md ("60 attempts, 10 s apart"). */
export const WAIT_BUDGET = { attempts: 60, intervalMs: 10_000 };

/** Waits until every `published` package is in the registry at the release version and serves its tarball. */
export function waitPublished(
	pkgs: ReleasePackage[],
	version: string,
	registry: Registry,
	opts: WaitOptions,
): Promise<void> {
	const wanted = pkgs.filter((p) => p.published).map((p) => ({ name: p.name, version }));
	return waitVisible(wanted, registry, opts);
}

/** Manifest fields where a package of the repository may depend on another one. */
export const DEP_FIELDS = [
	'dependencies',
	'devDependencies',
	'peerDependencies',
	'optionalDependencies',
] as const;

/**
 * The directory of the canon package: `packages/<dir>` with `canon/settings.json`, and the command those settings
 * name. No such package is legal; two are an error.
 */
export function canonPackageDir(root: string): { dir: string; command: string } | undefined {
	const packages = join(root, 'packages');
	if (!existsSync(packages)) return undefined;
	const settings = (dir: string) => join(packages, dir, 'canon', 'settings.json');
	const found = readdirSync(packages)
		.filter((dir) => existsSync(settings(dir)))
		.sort();
	const [dir] = found;
	if (dir === undefined) return undefined;
	if (found.length > 1) {
		throw new Error(`two canon packages: ${found.map((d) => `packages/${d}`).join(', ')}`);
	}
	const { command } = JSON.parse(readFileSync(settings(dir), 'utf8')) as { command?: unknown };
	if (typeof command !== 'string' || !COMMAND_NAME.test(command)) {
		throw new Error(`packages/${dir}/canon/settings.json: "command" is not a command name`);
	}
	return { dir, command };
}

/**
 * Writes one lockstep version into every package, every dependency between them (`DEP_FIELDS`: on a mismatch pnpm
 * silently takes the package from the registry) and every entry of the canon package's catalogs that names a
 * package of this repository. Fixtures are not touched: they hold the seed only, sync brings the catalogs in tests.
 */
export function setVersion(root: string, version: string): void {
	if (!SEMVER_RE.test(version)) {
		throw new Error(`version is not semver: "${version}"`);
	}
	// Before the first write: a repository with two canon packages stays untouched.
	const canon = canonPackageDir(root);
	const pkgs = releasePackages(root);
	const names = new Set(pkgs.map((p) => p.name));
	for (const { dir: pkg } of pkgs) {
		const path = join(root, 'packages', pkg, 'package.json');
		const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
		data.version = version;
		for (const field of DEP_FIELDS) {
			const deps = data[field] as Record<string, string> | undefined;
			if (!deps) continue;
			for (const name of Object.keys(deps)) if (names.has(name)) deps[name] = version;
		}
		writeFileSync(path, `${JSON.stringify(data, null, '\t')}\n`);
	}
	if (canon === undefined) return;
	const catalogsPath = join(root, 'packages', canon.dir, 'canon', 'catalogs.json');
	const catalogs = JSON.parse(readFileSync(catalogsPath, 'utf8')) as Record<
		string,
		Record<string, string>
	>;
	for (const entries of Object.values(catalogs)) {
		for (const name of Object.keys(entries)) {
			if (names.has(name)) entries[name] = version;
		}
	}
	writeFileSync(catalogsPath, `${JSON.stringify(catalogs, null, '\t')}\n`);
}

/** Throws when the version of any package differs from the version of the tag. */
export function checkTag(root: string, tag: string): void {
	const expected = stripTagPrefix(tag);
	const versions = releasePackages(root).map((p) => [p.dir, p.version] as const);
	if (versions.some(([, v]) => v !== expected)) {
		throw new Error(
			`tag ${tag}; package versions: ${versions.map(([d, v]) => `${d}=${v}`).join(', ')}`,
		);
	}
}

/** The one lockstep version of the published packages; a mismatch or no package at all is an error. */
export function lockstepVersion(pkgs: ReleasePackage[]): string {
	const pub = pkgs.filter((p) => p.published);
	const [version, ...others] = new Set(pub.map((p) => p.version));
	if (version === undefined) {
		throw new Error('nothing to publish: every package of packages/* is private, or there is none');
	}
	if (others.length > 0) {
		throw new Error(
			`package versions differ: ${pub.map((p) => `${p.dir}=${p.version}`).join(', ')}`,
		);
	}
	return version;
}
