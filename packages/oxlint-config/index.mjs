/**
 * Пресеты и слои правил объектами для `oxlint.config.{ts,mts}`. Источник правил — `.jsonc` рядом:
 * они читаются при загрузке, второй копии нет.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parse } from 'jsonc-parser';

/** Каждый вызов даёт новый объект: слои не делят ссылки с пресетами. */
const read = (name) => parse(readFileSync(new URL(`./${name}.jsonc`, import.meta.url), 'utf8'));

/**
 * @param name имя пресета
 * @param parents пресеты-объекты вместо строк `extends` файла
 */
const preset = (name, ...parents) => {
	const config = read(name);
	if (parents.length > 0) config.extends = parents;
	// Относительный путь плагина в объекте из `extends` oxlint отвергает.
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
