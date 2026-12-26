// The release of a repository with a canon: the version tag, the lockstep version of packages/*, publishing and
// the wait for the registry. Imports only `node:*` and engine files that do the same: the jobs that hold a key run
// without installing dependencies.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { jobNpmrc } from '../packages/engine/src/npmrc.ts';
import {
	npmRegistryReader,
	type Registry,
	type WaitOptions,
	waitVisible,
} from '../packages/engine/src/registry.ts';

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
			};
			return {
				dir,
				name: String(data.name),
				version: String(data.version),
				published: data.private !== true,
			};
		});
}

/** The registry port with publishing: reading is registry.ts, `publish` is npm. A fake in tests. */
export interface Publisher extends Registry {
	publish(dir: string): Promise<void>;
}

export function npmRegistry(npm: string, root: string, timeoutMs = 30_000): Publisher {
	const reader = npmRegistryReader((name) => jobNpmrc(process.env).forPackage(name), timeoutMs);
	return {
		has: (name, version) => reader.has(name, version),
		served: (name, version) => reader.served(name, version),
		publish(dir) {
			const r = spawnSync('node', [npm, 'publish', '--provenance', '--access', 'public'], {
				cwd: join(root, 'packages', dir),
				stdio: 'inherit',
			});
			return r.status === 0
				? Promise.resolve()
				: Promise.reject(new Error(`npm publish ${dir} exited with code ${String(r.status)}`));
		},
	};
}

/** Publishes the `published` packages in order; skips a version the registry already has (a rerun of the tag). */
export async function publishAll(
	pkgs: ReleasePackage[],
	registry: Publisher,
): Promise<{ published: string[]; skipped: string[] }> {
	const published: string[] = [];
	const skipped: string[] = [];
	for (const pkg of pkgs.filter((p) => p.published)) {
		if (await registry.has(pkg.name, pkg.version)) {
			console.log(`${pkg.name}@${pkg.version} is already in the registry — skipping`);
			skipped.push(pkg.name);
			continue;
		}
		await registry.publish(pkg.dir);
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
 * Writes one lockstep version into every package, every dependency between them (`DEP_FIELDS`: on a mismatch pnpm
 * silently takes the package from the registry) and every entry of the catalogs that names a package of this
 * repository. Fixtures are not touched: they hold the seed only, sync brings the catalogs in tests.
 */
export function setVersion(root: string, version: string): void {
	if (!SEMVER_RE.test(version)) {
		throw new Error(`version is not semver: "${version}"`);
	}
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
	const catalogsPath = join(root, 'packages', 'stack', 'canon', 'catalogs.json');
	const catalogs = JSON.parse(readFileSync(catalogsPath, 'utf8')) as Record<
		string,
		Record<string, string>
	>;
	for (const entries of Object.values(catalogs)) {
		for (const name of Object.keys(entries)) {
			if (name.startsWith('@alxwlw/')) entries[name] = version;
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
function lockstepVersion(pkgs: ReleasePackage[]): string {
	const pub = pkgs.filter((p) => p.published);
	const versions = new Set(pub.map((p) => p.version));
	const [version] = versions;
	if (version === undefined || versions.size !== 1) {
		throw new Error(
			`package versions differ: ${pub.map((p) => `${p.dir}=${p.version}`).join(', ')}`,
		);
	}
	return version;
}

if (import.meta.main) {
	const [command, arg = ''] = Bun.argv.slice(2);
	const usage =
		'usage: bun scripts/release.ts version <X.Y.Z> | sync-version | check-tag <tag> | publish';
	if (command === 'publish') {
		const npm = process.env.NPM;
		if (npm === undefined || npm === '') {
			console.error(`NPM, the absolute path to the npm CLI, is not set\n${usage}`);
			process.exit(2);
		}
		try {
			const pkgs = releasePackages(process.cwd());
			const version = lockstepVersion(pkgs);
			const registry = npmRegistry(npm, process.cwd());
			await publishAll(pkgs, registry);
			await waitPublished(pkgs, version, registry, WAIT_BUDGET);
		} catch (e) {
			console.error(e instanceof Error ? e.message : String(e));
			process.exit(1);
		}
		process.exit(0);
	}
	if (command === 'sync-version') {
		// The step after `changeset version`: that one writes package.json and knows nothing about catalogs.json.
		try {
			setVersion(process.cwd(), lockstepVersion(releasePackages(process.cwd())));
		} catch (e) {
			console.error(e instanceof Error ? e.message : String(e));
			process.exit(1);
		}
		process.exit(0);
	}
	if ((command !== 'version' && command !== 'check-tag') || arg === '') {
		console.error(usage);
		process.exit(2);
	}
	try {
		if (command === 'version') setVersion(process.cwd(), arg);
		else checkTag(process.cwd(), arg);
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		process.exit(1);
	}
}
