// `keepcanon schema`: the schema file of a canon package, on a temporary repository with the acme canon.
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

const STALE = 'packages/canon/schema.json is stale: run keepcanon schema';

function acmeRepo(): { root: string; dir: string; schema: string } {
	const root = mkdtempSync(join(tmpdir(), 'stack-schema-'));
	const dir = join(root, 'packages', 'canon');
	writeAcmeCanon(dir);
	return { root, dir, schema: join(dir, 'schema.json') };
}

async function run(cwd: string, ...argv: string[]) {
	const lines: string[] = [];
	const code = await runAuthor(
		{
			argv: ['schema', ...argv],
			env: {},
			cwd,
			engine: { name: 'e', version: '1.0.0', dependencies: {} },
		},
		{
			print: (stream, line) => void lines.push(`${stream}: ${line}`),
			publisher: npmRegistry,
			github: githubApi,
		},
	);
	return { code, lines };
}

test('schemaText: the canon schema, indented with tabs and ending with a newline', () => {
	const { dir } = acmeRepo();
	const source = readCanonSource(readCanonPackage(dir));
	const text = schemaText(dir);
	expect(text).toStartWith('{\n\t"$schema": ');
	expect(text).toEndWith('\n}\n');
	expect(JSON.parse(text)).toStrictEqual(stackConfigSchema(source.settings, knownGroups(source)));
	expect((JSON.parse(text) as { title: string }).title).toBe('acme config (.acme.jsonc)');
});

test('schema writes schema.json next to canon/, --check on a fresh file exits 0', async () => {
	const { root, dir, schema } = acmeRepo();
	expect(await run(root)).toStrictEqual({ code: 0, lines: [] });
	expect(readFileSync(schema, 'utf8')).toBe(schemaText(dir));
	expect(await run(root, '--check')).toStrictEqual({ code: 0, lines: [] });
});

test('schema --check after an edit of profiles exits 1, the file is unchanged', async () => {
	const { root, dir, schema } = acmeRepo();
	await run(root);
	const before = readFileSync(schema, 'utf8');
	const path = join(dir, 'canon', 'settings.json');
	const settings = JSON.parse(readFileSync(path, 'utf8')) as { profiles: string[] };
	writeFileSync(path, JSON.stringify({ ...settings, profiles: [...settings.profiles, 'extra'] }));
	expect(await run(root, '--check')).toStrictEqual({ code: 1, lines: [`err: ${STALE}`] });
	expect(readFileSync(schema, 'utf8')).toBe(before);
});

test('schema --check without the file exits 1, the file is not created', async () => {
	const { root, schema } = acmeRepo();
	expect(await run(root, '--check')).toStrictEqual({ code: 1, lines: [`err: ${STALE}`] });
	expect(existsSync(schema)).toBe(false);
});

test('schema without a canon package exits 1 with one line', async () => {
	const root = mkdtempSync(join(tmpdir(), 'stack-schema-none-'));
	mkdirSync(join(root, 'packages'));
	expect(await run(root)).toStrictEqual({
		code: 1,
		lines: ['err: no canon package: packages/*/canon/settings.json not found'],
	});
});
