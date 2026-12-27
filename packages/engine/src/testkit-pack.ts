import { spawnSync } from 'node:child_process';

import { expect } from 'bun:test';

import { type ReleasePackage, releasePackages } from './release.ts';

// The content of a tarball: the paths that npm would put into the archive of the package in `dir`.
export function packedPaths(dir: string): string[] {
	const res = spawnSync('npm', ['pack', '--dry-run', '--json'], {
		cwd: dir,
		encoding: 'utf8',
	});
	expect(res.status).toBe(0);
	const packed = (JSON.parse(res.stdout) as { files: { path: string }[] }[])[0]?.files ?? [];
	return packed.map((f) => f.path);
}

// A test file and a test helper by their paths: neither belongs in the tarball of a canon.
export const isTest = (p: string): boolean => p.endsWith('.test.ts');
export const isTestkit = (p: string): boolean => /(^|\/)testkit[^/]*\.ts$/.test(p) && !isTest(p);

// The packages of the engine's own repository that are no canon; any other package under packages/ belongs to a canon.
export const PRODUCT_DIRS: readonly string[] = ['engine', 'repo-rules'];

// The releasable packages of the repository in `root`, split in two: every package is on exactly one side, so a new
// one is derived into a side and never left out.
export function packageSides(root: string): { product: ReleasePackage[]; canon: ReleasePackage[] } {
	const all = releasePackages(root);
	return {
		product: all.filter((p) => PRODUCT_DIRS.includes(p.dir)),
		canon: all.filter((p) => !PRODUCT_DIRS.includes(p.dir)),
	};
}

// What npm would silently change in the manifest of the package in `dir` on publish: the warning lines of a dry run.
// `--dry-run` still asks the registry, so between releases it answers that the version cannot be published over. That
// is the normal state of every version then, not a fault of the manifest: this one error is tolerated, no other.
export function manifestCorrections(dir: string): string[] {
	const res = spawnSync('npm', ['publish', '--dry-run', '--provenance=false'], {
		cwd: dir,
		encoding: 'utf8',
	});
	const out = `${res.stdout}${res.stderr}`;
	if (!out.includes('cannot publish over the previously published')) expect(res.status).toBe(0);
	return out
		.split('\n')
		.filter((l) => l.includes('auto-corrected') || l.includes('was invalid and removed'));
}
