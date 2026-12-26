import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { expect } from 'bun:test';

import { ROOT } from '../../engine/src/testkit.ts';

// Состав тарболла: пути, которые npm положил бы в архив.
export function packedPaths(pkg: string): string[] {
	const res = spawnSync('npm', ['pack', '--dry-run', '--json'], {
		cwd: join(ROOT, 'packages', pkg),
		encoding: 'utf8',
	});
	expect(res.status).toBe(0);
	const packed = (JSON.parse(res.stdout) as { files: { path: string }[] }[])[0]?.files ?? [];
	return packed.map((f) => f.path);
}
