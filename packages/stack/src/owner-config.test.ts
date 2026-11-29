import { readFileSync } from 'node:fs';

import { expect, test } from 'bun:test';

import { knownGroups } from '../../engine/src/canon.ts';
import { stackConfigSchema } from '../../engine/src/config.ts';
import { OWNER_SOURCE, SCHEMA_PATH } from './testkit-owner.ts';

// schema.json читает редактор по `$schema`, который пишет init; CLI его не читает. Файл — производный:
// форму заявляют профили настроек канона, CONFIG_KEYS, EXCEPTION_SHAPES и группы канона, схема строится из них.
test('schema.json равен схеме, построенной из констант читателя и групп канона', () => {
	const built = stackConfigSchema(OWNER_SOURCE.settings, knownGroups(OWNER_SOURCE));
	expect(JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'))).toEqual(built);
});
