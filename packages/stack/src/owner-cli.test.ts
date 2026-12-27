import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BARE, repoDir, spawnIn } from '@alxwlw/stack-engine/internal/testkit.ts';
import { expect, test } from 'bun:test';

import { CLI, OWNER_SOURCE, runCli } from './testkit-owner.ts';

// Исходники движка — соседний пакет (решение 4 плана фазы 5).
const ENGINE_DIR = join(import.meta.dir, '..', '..', 'engine', 'src');

test('вход: argv доходит до функции команды, код возвращается, каналы не перепутаны', async () => {
	const dir = repoDir(BARE);
	expect(await runCli(['init', '--profile', 'node'], dir)).toStrictEqual({
		code: 0,
		out: `created ${join(dir, '.stack.jsonc')}\n`,
		err: '',
	});
	const red = await runCli(['check'], dir);
	expect({ code: red.code, out: red.out }).toStrictEqual({ code: 1, out: '' });
	expect(red.err).toContain('finding(s)');
	const synced = await runCli(['sync'], dir);
	expect({ code: synced.code, err: synced.err }).toStrictEqual({ code: 0, err: '' });
	expect(synced.out).toEndWith('canon applied\n');
	expect(await runCli(['check'], dir)).toStrictEqual({
		code: 0,
		out: 'canon: no drift\n',
		err: '',
	});
	const usage = await runCli(['sync', '--bogus'], dir);
	expect({ code: usage.code, out: usage.out }).toStrictEqual({ code: 2, out: '' });
	expect(usage.err).toStartWith("Unknown option '--bogus'");
	expect(usage.err).not.toContain('cli.mjs');
	expect(await runCli(['sync-pr'], dir, { GH_TOKEN: '', STACK_APP_SLUG: '' })).toStrictEqual({
		code: 2,
		out: '',
		err: 'sync-pr needs GH_TOKEN and STACK_APP_SLUG in the environment\n',
	});
	expect(await runCli(['peers-baseline'], dir)).toStrictEqual({
		code: 2,
		out: '',
		err: 'peers-baseline needs "peers" in "with" of .stack.jsonc\n',
	});
}, 60_000);

test('версия проводника — версия stack, даже когда у репозитория свой repo-rules в node_modules', async () => {
	const dir = repoDir({
		'node_modules/@alxwlw/repo-rules/package.json':
			'{"name":"@alxwlw/repo-rules","version":"0.0.1","type":"module","exports":{".":"./src/main.mjs"}}',
		'node_modules/@alxwlw/repo-rules/src/main.mjs':
			'export const main = (_a, _e, out) => (out("0.0.1"), 0);\nexport const run = main;\n',
	});
	const r = await spawnIn(['bun', CLI, 'repo-rules', '--version'], dir);
	expect(r).toStrictEqual({ code: 0, out: `${OWNER_SOURCE.manifest.version}\n`, err: '' });
});

test('main.ts берёт repo-rules по имени пакета, не по пути в соседний каталог', () => {
	const imports = new Bun.Transpiler({ loader: 'ts' })
		.scanImports(readFileSync(join(ENGINE_DIR, 'main.ts'), 'utf8').replace(/^#!.*\n/, ''))
		.map((i) => i.path);
	expect(imports).toContain('@alxwlw/repo-rules');
	expect(imports.filter((p) => p.includes('repo-rules/'))).toStrictEqual([]);
});
