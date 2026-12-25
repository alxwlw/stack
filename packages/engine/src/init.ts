import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CanonSource } from './canon.ts';
import { type Profile, StackConfigError } from './config.ts';

// `oxfmt --check` канона (printWidth 100, ширина табуляции 2) держит короткий массив на одной строке, а
// длиннее — по элементу на строку; `JSON.stringify(…, null, '\t')` переносит всегда. Файл, созданный
// `stack init`, обязан проходить этот гейт до первой правки, поэтому `with` раскладывается здесь так же.
// ponytail: считается ширина одной строки с латиницей — все имена групп такие.
function withLine(items: readonly string[]): string {
	const quoted = items.map((s) => JSON.stringify(s));
	const line = `\t"with": [${quoted.join(', ')}],`;
	// Табуляция в начале — две колонки, а в длине строки один символ.
	if (line.length + 1 <= 100) return `${line}\n`;
	return `\t"with": [\n${quoted.map((q) => `\t\t${q},\n`).join('')}\t],\n`;
}

export function initConfig(
	repoRoot: string,
	source: Pick<CanonSource, 'settings' | 'manifest'>,
	opts: { profile: Profile; with?: string[] },
): string {
	const { configFile } = source.settings;
	const path = join(repoRoot, configFile);
	if (existsSync(path)) throw new StackConfigError(`${configFile} already exists`);
	const body =
		'{\n' +
		`\t"$schema": "./node_modules/${source.manifest.name}/schema.json",\n` +
		`\t"profile": ${JSON.stringify(opts.profile)},\n` +
		withLine(opts.with ?? []) +
		'\t"exceptions": [],\n' +
		'}\n';
	writeFileSync(path, body);
	return path;
}
