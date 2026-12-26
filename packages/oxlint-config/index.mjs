/**
 * Presets and rule layers as objects for `oxlint.config.{ts,mts}`. The source of the rules is the `.jsonc` files
 * beside it: they are read on load, there is no second copy.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parse } from 'jsonc-parser';

/** Each call gives a new object: layers share no references with presets. */
const read = (name) => parse(readFileSync(new URL(`./${name}.jsonc`, import.meta.url), 'utf8'));

/**
 * @param name preset name
 * @param parents preset objects instead of the file's `extends` strings
 */
const preset = (name, ...parents) => {
	const config = read(name);
	if (parents.length > 0) config.extends = parents;
	// oxlint rejects a relative plugin path in an object from `extends`.
	for (const plugin of config.jsPlugins ?? []) {
		plugin.specifier = fileURLToPath(new URL(plugin.specifier, import.meta.url));
	}
	return config;
};

export const base = preset('base');
export const node = preset('node', base);
export const nest = preset('nest', node);
export const react = preset('react', base);
export const next = preset('next', react);
export const library = preset('library');

const reactFile = read('react');
const baseFile = read('base');

export const reactLayer = {
	plugins: reactFile.plugins.filter((plugin) => !baseFile.plugins.includes(plugin)),
	env: Object.fromEntries(
		Object.entries(reactFile.env).filter(([name, value]) => baseFile.env[name] !== value),
	),
	rules: reactFile.rules,
};

const outOfProgram = baseFile.overrides.find((override) => override.files.includes('**/*.test.ts'));
if (!outOfProgram) {
	throw new Error('@alxwlw/oxlint-config: base.jsonc has no override with **/*.test.ts');
}

export const outOfProgramLayer = { files: outOfProgram.files, rules: outOfProgram.rules };
