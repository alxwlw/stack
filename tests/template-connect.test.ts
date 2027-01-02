// "Connect a repository" of the README that `keepcanon create` writes, read literally: its commands, and its
// fragments of pnpm-workspace.yaml and of the config file, placed into a consumer that has files of its own.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { parsePins } from '../packages/engine/src/canon.ts';
import { runTool } from '../packages/engine/src/testkit.ts';
import { createdRepository, ENGINE, ENGINE_DIR } from './testkit-template.ts';

const LINT = '.github/workflows/acme-lint.yml';

describe.each<['public' | 'closed', string | undefined]>([
	['public', undefined],
	['closed', 'npm.pkg.github.com'],
])('connecting a repository: %s', (kind, registry) => {
	const { root, files, text } = createdRepository(kind, registry);
	const readme = text('README.md');
	const section = readme.slice(readme.indexOf('Connect a repository'));
	const blocks = (lang: string) =>
		[...section.matchAll(new RegExp(`^\`\`\`${lang}\\n([\\s\\S]*?)^\`\`\`$`, 'gm'))].map(
			(m) => m[1] ?? '',
		);
	// What stands between the brackets of `exceptions` in the n-th fragment: every entry ends with a comma.
	const entries = (n: number): string => {
		const block = blocks('jsonc')[n] ?? '';
		return block.slice(block.indexOf('[') + 1, block.lastIndexOf(']'));
	};

	const cli = (cwd: string, ...argv: string[]) =>
		runTool('bun', [join(root, 'packages/canon/src/cli.mjs'), ...argv], cwd);
	const must = (cwd: string, ...argv: string[]) => {
		const r = cli(cwd, ...argv);
		expect(r.status, r.ctx).toBe(0);
	};
	const read = (dir: string, path: string) => readFileSync(join(dir, path), 'utf8');

	const OWN = {
		'.editorconfig': 'root = true\n',
		'.prototools': 'node = "24.0.0"\npnpm = "10.12.1"\nbun = "1.3.0"\n',
		'.oxlintrc.json': '{ "rules": {} }\n',
	};
	// A repository on pnpm 10 after the `pnpm add` of the README, with a delay on fresh versions of its own.
	const consumer = (): string => {
		const dir = mkdtempSync(join(tmpdir(), 'stack-template-connect-'));
		const all = {
			...OWN,
			'package.json':
				'{ "name": "app", "private": true, "packageManager": "pnpm@10.12.1", "devDependencies": { "@acme/canon": "catalog:dev", "oxlint": "catalog:dev" } }\n',
			'pnpm-workspace.yaml': `minimumReleaseAge: 1440\n${blocks('yaml')[0]}catalogs:\n  dev:\n    '@acme/canon': ^0.1.0\n    oxlint: ^1.0.0\n`,
		};
		for (const [path, content] of Object.entries(all)) writeFileSync(join(dir, path), content);
		must(dir, 'init', '--profile', 'node');
		return dir;
	};
	const hold = (dir: string, list: string) => {
		const config = read(dir, '.acme.jsonc');
		expect(config).toContain('"exceptions": [],');
		writeFileSync(
			join(dir, '.acme.jsonc'),
			config.replace('"exceptions": [],', `"exceptions": [${list}],`),
		);
	};

	test('the commands, in their order: add, init and check, then sync, install, the linter and check', () => {
		const scope =
			registry === undefined ? [] : [`printf '\\n@acme:registry=https://${registry}\\n' >> .npmrc`];
		const [, ...commands] = blocks('bash').map((block) => block.trimEnd().split('\n'));
		expect(commands).toStrictEqual([
			[
				...scope,
				'pnpm add -D --save-catalog-name=dev @acme/canon oxlint',
				'pnpm exec acme init --profile node',
				'pnpm exec acme check',
			],
			[
				'pnpm exec acme sync',
				'pnpm install',
				'pnpm exec oxlint --disable-nested-config',
				'pnpm exec acme check',
			],
		]);
	});

	test('the age fragment names the three packages of a release and stands before the first pnpm add', () => {
		const [fragment = '', ...others] = blocks('yaml');
		expect(others).toStrictEqual([]);
		expect(fragment).toStartWith('minimumReleaseAgeExclude:\n');
		const manifest = JSON.parse(readFileSync(join(ENGINE_DIR, 'package.json'), 'utf8')) as {
			dependencies: Record<string, string>;
		};
		const rules = Object.keys(manifest.dependencies).filter((name) => name.startsWith('@alxwlw/'));
		expect(rules).toStrictEqual(['@alxwlw/repo-rules']);
		expect(parseYaml(fragment)).toStrictEqual({
			minimumReleaseAgeExclude: ['@acme/canon', ENGINE.name, ...rules],
		});
		expect(section.indexOf(fragment)).toBeLessThan(section.indexOf('pnpm add -D'));
		// The two cases in which pnpm refuses a release that is minutes old.
		const words = section.slice(0, section.indexOf(fragment)).replaceAll('\n', ' ');
		expect(words).toContain('pnpm 10.12.1 or later');
		expect(words).toContain('sets `minimumReleaseAge`, or the repository is still on pnpm 10,');
		// Without the lines the failure shows late, and the young version can be the engine's.
		expect(words).toContain('the engine it uses can be less than a day old too');
		expect(words).toContain('a later `pnpm install` fails, the one after `sync` or the one in CI');
		expect(words).toContain('**Only select repositories**');
	});

	test('with proto, the tools get a version for the connected repository before the first pnpm add', () => {
		const words = section.slice(0, section.indexOf('pnpm add -D')).replaceAll('\n', ' ');
		const advice = words.slice(words.indexOf('With proto, '));
		for (const said of [
			'With proto, ',
			'proto picks the version of a tool by the directory',
			'no `.prototools` before the first `sync`',
			'the one in the `.prototools` of this repository',
			'`proto pin node <version> --to global` and the same for `bun` and `pnpm`',
			// In this order: pnpm needs node, and the command of the canon starts Bun.
			'run `proto install node`, `proto install pnpm` and `proto install bun`, in this order',
			'in its `.prototools`, `packageManager` or `.nvmrc` for one',
			'Where no file of it names a tool, proto installs the latest version of that tool',
			'`sync` then pins the version of the canon',
		]) {
			expect(advice).toContain(said.replace('__OWNER__', 'acme'));
		}
	});

	test('the private key of the bot: the link of the message, the page Key pairs and its button', () => {
		const words = readme
			.slice(readme.indexOf('## 2. Create the bot'), readme.indexOf('gh secret set'))
			.replaceAll('\n', ' ');
		for (const said of [
			'**App ID**',
			'message at the top',
			'**Key pairs**',
			'**Credentials**',
			'**New key**',
			'`bot.pem`',
		]) {
			expect(words).toContain(said);
		}
	});

	// The version that `pnpm add` took can be newer than the one of the canon.
	test('a newer oxlint is catalog-drift, sync sets the older one of the canon, and the text says so', () => {
		const dir = consumer();
		const workspace = read(dir, 'pnpm-workspace.yaml');
		writeFileSync(
			join(dir, 'pnpm-workspace.yaml'),
			workspace.replace('oxlint: ^1.0.0', 'oxlint: ^99.0.0'),
		);
		const r = cli(dir, 'check');
		expect(r.stderr).toContain('catalog-drift: ');
		expect(r.stderr).toContain('^99.0.0 instead of ');
		must(dir, 'sync');
		const { dev } = JSON.parse(text('packages/canon/canon/catalogs.json')) as {
			dev: { oxlint: string };
		};
		const after = parseYaml(read(dir, 'pnpm-workspace.yaml')) as {
			catalogs: { dev: { oxlint: string } };
		};
		expect(after.catalogs.dev.oxlint).toBe(dev.oxlint);
		for (const said of [
			'`pnpm add` takes the newest `oxlint`',
			'`catalog-drift`',
			'version of the canon',
			'even an older one',
		]) {
			expect(warning).toContain(said);
		}
	});

	// proto 0.66 does not apply the `proto` line of a file that is not trusted, in either repository.
	test('with proto, the command that trusts .prototools stands where proto install is first named', () => {
		const words = readme.slice(0, readme.indexOf('## 1. ')).replaceAll('\n', ' ');
		const advice = words.slice(words.indexOf('With [proto]'));
		for (const said of [
			'has not been trusted',
			'`proto trust .prototools`',
			'where `sync` has written',
		]) {
			expect(advice).toContain(said);
		}
	});

	test('without exceptions check is red before sync and names what sync changes', () => {
		const dir = consumer();
		const r = cli(dir, 'check');
		expect(r.status, r.ctx).toBe(1);
		for (const target of [
			'.editorconfig',
			'.oxlintrc.json',
			'package.json:packageManager',
			'.github/workflows/acme-check.yml',
			LINT,
		]) {
			expect(r.stderr).toContain(`: ${target} — `);
		}
		// Nothing has changed yet.
		expect(read(dir, '.editorconfig')).toBe(OWN['.editorconfig']);
	});

	// Between the first command block and the first fragment of the config file: what is read before `sync`.
	const warning = section
		.slice(section.indexOf('pnpm exec acme check\n'), section.indexOf('```jsonc'))
		.replaceAll('\n', ' ');

	test('before sync: the files written whole, packageManager and the way to keep something are named', () => {
		for (const words of [
			'`sync` writes each file of the canon whole',
			'`.editorconfig` or `.oxlintrc.json`',
			'sets a `packageManager` that names another pnpm, older or newer, to the pnpm of the canon',
			'`exceptions` list of `.acme.jsonc`',
			'replaces your `.editorconfig` whole, on purpose',
			'with an exception, or change the file in the canon',
		]) {
			expect(warning).toContain(words);
		}
	});

	test('sync lowers a packageManager that is newer than the pnpm of the canon', () => {
		const dir = consumer();
		const manifest = JSON.parse(read(dir, 'package.json')) as object;
		writeFileSync(
			join(dir, 'package.json'),
			JSON.stringify({ ...manifest, packageManager: 'pnpm@99.0.0' }),
		);
		must(dir, 'sync');
		const { pnpm } = parsePins(text('packages/canon/canon/files/prototools'));
		expect(pnpm).not.toBe('99.0.0');
		expect(
			(JSON.parse(read(dir, 'package.json')) as { packageManager: string }).packageManager,
		).toBe(`pnpm@${pnpm}`);
	});

	test('what sync does not fix is left for the hand: engines.node stays red, and the text says so before sync', () => {
		const dir = consumer();
		const manifest = JSON.parse(read(dir, 'package.json')) as object;
		writeFileSync(
			join(dir, 'package.json'),
			JSON.stringify({ ...manifest, engines: { node: '22.x' } }),
		);
		must(dir, 'sync');
		const r = cli(dir, 'check');
		expect(r.status, r.ctx).toBe(1);
		expect(r.stderr).toContain('engines-node: ');
		expect(r.stderr).toContain('acme sync does not fix these');
		expect(warning).toContain('an `engines.node` that the node of the canon does not satisfy');
		expect(warning).toContain('fix that by hand before the last `check`');
	});

	// The advice for a repository that holds .prototools and has none yet, and no packageManager either.
	test('the copy of the canon file, without its first line and with another pnpm, is held and check is green', () => {
		const dir = mkdtempSync(join(tmpdir(), 'stack-template-connect-'));
		writeFileSync(join(dir, 'package.json'), '{ "name": "app", "private": true }\n');
		must(dir, 'init', '--profile', 'node');
		hold(dir, entries(0));
		const [header = '', ...rest] = text('packages/canon/canon/files/prototools').split('\n');
		expect(header).toStartWith('# Written by `acme sync`');
		const copy = rest.join('\n').replace(/^pnpm = .*$/m, 'pnpm = "10.12.1"');
		expect(parsePins(copy)).toMatchObject({ pnpm: '10.12.1' });
		writeFileSync(join(dir, '.prototools'), copy);
		must(dir, 'sync');
		expect(read(dir, '.prototools')).toBe(copy);
		must(dir, 'check');
		const advice = section.replaceAll('\n', ' ');
		expect(advice).toContain('delete its first line');
		expect(advice).toContain('set its `pnpm` to the version the repository uses');
	});

	test('both fragments before sync: the files of the repository and packageManager stay, check is green', () => {
		const dir = consumer();
		expect(blocks('jsonc')).toHaveLength(2);
		hold(dir, entries(0) + entries(1));
		must(dir, 'sync');
		for (const [path, content] of Object.entries(OWN)) expect(read(dir, path)).toBe(content);
		expect(existsSync(join(dir, LINT))).toBe(false);
		expect(
			(JSON.parse(read(dir, 'package.json')) as { packageManager: string }).packageManager,
		).toBe('pnpm@10.12.1');
		must(dir, 'check');
	});

	test('the linter fragment after sync: green once the workflow is deleted and the own config is back', () => {
		const dir = consumer();
		hold(dir, entries(0));
		must(dir, 'sync');
		rmSync(join(dir, LINT));
		writeFileSync(join(dir, '.oxlintrc.json'), OWN['.oxlintrc.json']);
		const config = read(dir, '.acme.jsonc');
		writeFileSync(join(dir, '.acme.jsonc'), config.replace('\t],', `${entries(1)}],`));
		must(dir, 'check');
	});

	test('what the text says about proto and the file to copy is in the repository', () => {
		const tools = Object.keys(parsePins(text('.prototools'))).filter((tool) => tool !== 'proto');
		expect(tools.toSorted()).toStrictEqual(['bun', 'node', 'npm', 'pnpm']);
		expect(readme).toContain('`proto install` brings Node, npm, pnpm and Bun');
		const path = 'packages/canon/canon/files/prototools';
		expect(section).toContain(`\`${path}\``);
		expect(Object.keys(files)).toContain(path);
		// Only a public canon claims its name on npm.
		expect(readme.includes('(https://www.npmjs.com/org/create)')).toBe(kind === 'public');
	});
});
