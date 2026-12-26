import { type Canon, pinOf } from './canon.ts';
import type { Drift } from './findings.ts';
import type { Repo } from './repo.ts';

// package.json#packageManager is a second source of the pnpm version beside .prototools: pnpm switches to the
// version in the field itself, and the canon's pin silently stops working. The field is kept at the canon's pin.
// The address is .prototools: one exception holds both symptoms of one decision.
export function planPackageManager(repo: Repo, canon: Canon): Drift[] {
	const current = repo.packages.get('package.json')?.packageManager;
	if (typeof current !== 'string' || !current.startsWith('pnpm@')) return [];
	// `pnpm@11.15.0+sha512.…` — the hash belongs to the same version, only the version is compared.
	if (current.slice('pnpm@'.length).split('+')[0] === pinOf(canon.pins, 'pnpm')) return [];
	const want = `pnpm@${pinOf(canon.pins, 'pnpm')}`;
	return [
		{
			code: 'package-manager',
			target: 'package.json:packageManager',
			message: `"${current}" instead of "${want}" — pnpm would switch to it and bypass .prototools`,
			fix: `package.json packageManager: ${current} → ${want}`,
			change: { kind: 'json-set', file: 'package.json', path: ['packageManager'], value: want },
		},
	];
}
