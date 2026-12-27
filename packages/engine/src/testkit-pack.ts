import { spawnSync } from 'node:child_process';

import { expect } from 'bun:test';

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
