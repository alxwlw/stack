import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CanonSettings } from './canon-settings.ts';
import { isOwnPackage, type ownPackages, type StackManifest } from './own-packages.ts';
import { PACKAGE_NAME } from './rule-settings.ts';

// The canon package: the canon/ directory and the package's package.json, not validated yet. Only readCanonPackage
// knows the layout; everything else receives the package as a parameter.
export type CanonPackage = { readonly dir: string; readonly manifest: unknown };

// A violation in the canon package's package.json is a defect of the package: a plain Error with the `canon package: `
// prefix.
function bad(message: string): never {
	throw new Error(`canon package: ${message}`);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const isStringMap = (v: unknown): v is Record<string, string> =>
	isRecord(v) && Object.values(v).every((x) => typeof x === 'string');

export function readCanonPackage(root: string): CanonPackage {
	const path = join(root, 'package.json');
	let text: string;
	try {
		text = readFileSync(path, 'utf8');
	} catch {
		return bad(`no package.json in ${root}`);
	}
	try {
		return { dir: join(root, 'canon'), manifest: JSON.parse(text) };
	} catch {
		return bad('package.json does not parse as JSON');
	}
}

// The canon package's package.json: name, version, dependencies and the command from the settings in bin; every
// ownPackages pattern matches the canon package's own name, a dev catalog entry or a dependency (otherwise a typo in a
// pattern reads as "there are no own packages"). Returns only name, version and dependencies.
export function checkCanonManifest(
	raw: unknown,
	settings: CanonSettings,
	dev: Parameters<typeof ownPackages>[0],
): StackManifest {
	if (!isRecord(raw)) return bad('package.json must be an object');
	const { name, version, dependencies, bin } = raw;
	if (typeof name !== 'string' || !PACKAGE_NAME.test(name)) {
		return bad('"name" must be a package name');
	}
	if (typeof version !== 'string' || version === '') {
		return bad('"version" must be a non-empty string');
	}
	if (dependencies !== undefined && !isStringMap(dependencies)) {
		return bad('"dependencies" must map package names to version strings');
	}
	if (!isStringMap(bin)) return bad('"bin" must map command names to files');
	if (!Object.hasOwn(bin, settings.command)) {
		return bad(
			`"bin" has no ${JSON.stringify(settings.command)} command, which "command" in the canon settings names`,
		);
	}
	const names = [name, ...Object.keys(dev ?? {}), ...Object.keys(dependencies ?? {})];
	settings.ownPackages.forEach((pattern, i) => {
		if (!names.some((n) => isOwnPackage([pattern], n))) {
			throw new Error(
				`canon settings: "ownPackages[${i}]" (${JSON.stringify(pattern)}) matches neither the canon package, a dev catalog entry nor a dependency of the canon package`,
			);
		}
	});
	return dependencies === undefined ? { name, version } : { name, version, dependencies };
}
