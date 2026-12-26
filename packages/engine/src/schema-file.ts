// The text of a canon package's schema.json, built from its canon. Needs the installed dependencies of the canon
// readers, so the command imports this file only when it runs `schema`.
import { knownGroups, readCanonSource } from './canon.ts';
import { readCanonPackage } from './canon-package.ts';
import { stackConfigSchema } from './config.ts';

/** `packageRoot` is the directory with `canon/` and `package.json`. */
export function schemaText(packageRoot: string): string {
	const source = readCanonSource(readCanonPackage(packageRoot));
	return `${JSON.stringify(stackConfigSchema(source.settings, knownGroups(source)), null, '\t')}\n`;
}
