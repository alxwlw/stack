import type { Wanted } from './registry.ts';
import { SEMVER_RE } from './release.ts';

export interface StackManifest {
	name: string;
	version: string;
	dependencies?: Record<string, string>;
}

// A pattern ending in `/` is a name prefix (scope); any other is an exact name.
export function isOwnPackage(patterns: readonly string[], name: string): boolean {
	return patterns.some((p) => (p.endsWith('/') ? name.startsWith(p) : name === p));
}

// Own packages: the entries of the dev catalog matching the canon's patterns, in catalog order and at its versions,
// then the dependencies from the manifest matching the same patterns and not yet listed: at the version written there
// when it is an exact one (SEMVER_RE), otherwise at the package's own version (a range, `workspace:` or `catalog:` does
// not fit `name@version`).
export function ownPackages(
	dev: Record<string, string> | undefined,
	manifest: StackManifest,
	patterns: readonly string[],
): Wanted[] {
	const own: Wanted[] = Object.entries(dev ?? {})
		.filter(([name]) => isOwnPackage(patterns, name))
		.map(([name, version]) => ({ name, version }));
	for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
		if (!isOwnPackage(patterns, name) || own.some((p) => p.name === name)) continue;
		own.push({ name, version: SEMVER_RE.test(spec) ? spec : manifest.version });
	}
	return own;
}
