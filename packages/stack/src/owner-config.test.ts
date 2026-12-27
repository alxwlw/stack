import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { runAuthor } from '../../engine/src/author.ts';
import { knownGroups } from '../../engine/src/canon.ts';
import { stackConfigSchema } from '../../engine/src/config.ts';
import { npmRegistry } from '../../engine/src/release.ts';
import { githubApi } from '../../engine/src/rollout.ts';
import { OWNER_SOURCE, SCHEMA_PATH } from './testkit-owner.ts';

// schema.json читает редактор по `$schema`, который пишет init; CLI его не читает. Файл — производный:
// форму заявляют профили настроек канона, CONFIG_KEYS, EXCEPTION_SHAPES и группы канона, схема строится из них.
test('schema.json равен схеме, построенной из констант читателя и групп канона', () => {
	const built = stackConfigSchema(OWNER_SOURCE.settings, knownGroups(OWNER_SOURCE));
	expect(JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'))).toEqual(built);
});

// Команда автора пишет тот же файл, что лежит в пакете: копия канона, schema, сравнение побайтно.
test('stack-engine schema на копии пакета канона пишет schema.json побайтно', async () => {
	const root = mkdtempSync(join(tmpdir(), 'stack-schema-'));
	try {
		const copy = join(root, 'packages', 'stack');
		const source = join(SCHEMA_PATH, '..');
		cpSync(join(source, 'canon'), join(copy, 'canon'), { recursive: true });
		cpSync(join(source, 'package.json'), join(copy, 'package.json'));
		const lines: string[] = [];
		const code = await runAuthor(
			{ argv: ['schema'], env: {}, cwd: root, engine: { name: 'e', version: '1.0.0' } },
			{ print: (_stream, line) => lines.push(line), publisher: npmRegistry, github: githubApi },
		);
		expect({ code, lines }).toStrictEqual({ code: 0, lines: [] });
		expect(readFileSync(join(copy, 'schema.json'), 'utf8')).toBe(readFileSync(SCHEMA_PATH, 'utf8'));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
