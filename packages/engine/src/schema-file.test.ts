// `stack-engine schema`: schema.json пакета канона на временном репозитории с каноном acme.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { runAuthor } from './author.ts';
import { knownGroups, readCanonSource } from './canon.ts';
import { readCanonPackage } from './canon-package.ts';
import { stackConfigSchema } from './config.ts';
import { npmRegistry } from './release.ts';
import { githubApi } from './rollout.ts';
import { schemaText } from './schema-file.ts';
import { writeAcmeCanon } from './testkit-acme.ts';

const STALE = 'packages/canon/schema.json is stale: run stack-engine schema';

function acmeRepo(): { root: string; dir: string; schema: string } {
	const root = mkdtempSync(join(tmpdir(), 'stack-schema-'));
	const dir = join(root, 'packages', 'canon');
	writeAcmeCanon(dir);
	return { root, dir, schema: join(dir, 'schema.json') };
}

async function run(cwd: string, ...argv: string[]) {
	const lines: string[] = [];
	const code = await runAuthor(
		{ argv: ['schema', ...argv], env: {}, cwd, engine: { name: 'e', version: '1.0.0' } },
		{
			print: (stream, line) => void lines.push(`${stream}: ${line}`),
			publisher: npmRegistry,
			github: githubApi,
		},
	);
	return { code, lines };
}

test('schemaText: схема канона с отступом табами и переводом строки в конце', () => {
	const { dir } = acmeRepo();
	const source = readCanonSource(readCanonPackage(dir));
	const text = schemaText(dir);
	expect(text).toStartWith('{\n\t"$schema": ');
	expect(text).toEndWith('\n}\n');
	expect(JSON.parse(text)).toStrictEqual(stackConfigSchema(source.settings, knownGroups(source)));
	expect((JSON.parse(text) as { title: string }).title).toBe('acme config (.acme.jsonc)');
});

test('schema пишет schema.json рядом с canon/, --check на свежем файле — код 0', async () => {
	const { root, dir, schema } = acmeRepo();
	expect(await run(root)).toStrictEqual({ code: 0, lines: [] });
	expect(readFileSync(schema, 'utf8')).toBe(schemaText(dir));
	expect(await run(root, '--check')).toStrictEqual({ code: 0, lines: [] });
});

test('schema --check после правки profiles — код 1, файл не изменён', async () => {
	const { root, dir, schema } = acmeRepo();
	await run(root);
	const before = readFileSync(schema, 'utf8');
	const path = join(dir, 'canon', 'settings.json');
	const settings = JSON.parse(readFileSync(path, 'utf8')) as { profiles: string[] };
	writeFileSync(path, JSON.stringify({ ...settings, profiles: [...settings.profiles, 'extra'] }));
	expect(await run(root, '--check')).toStrictEqual({ code: 1, lines: [`err: ${STALE}`] });
	expect(readFileSync(schema, 'utf8')).toBe(before);
});

test('schema --check без файла — код 1, файл не создан', async () => {
	const { root, schema } = acmeRepo();
	expect(await run(root, '--check')).toStrictEqual({ code: 1, lines: [`err: ${STALE}`] });
	expect(existsSync(schema)).toBe(false);
});

test('schema без пакета канона — код 1 с одной строкой', async () => {
	const root = mkdtempSync(join(tmpdir(), 'stack-schema-none-'));
	mkdirSync(join(root, 'packages'));
	expect(await run(root)).toStrictEqual({
		code: 1,
		lines: ['err: no canon package: packages/*/canon/settings.json not found'],
	});
});
