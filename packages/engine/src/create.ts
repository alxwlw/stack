// `keepcanon create`: writes the repository of a new canon from the template of this package. No network, no git and
// no install: the README it writes holds the steps that are left. schema.json is built by the readers of the canon,
// which need the installed dependencies, so the command imports this file only when it runs `create`.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { usage } from './args.ts';
import type { Engine } from './author.ts';
import { COMMAND_NAME } from './names.ts';
import { PACKAGE_NAME } from './rule-settings.ts';
import { schemaText } from './schema-file.ts';

export interface CreateOptions {
	dir: string;
	package: string;
	command: string;
	/** `<owner>/<name>` on GitHub. */
	repo: string;
	/** The host of a private npm registry, without a scheme; absent — the canon is public, on npm. */
	registry?: string;
	/** The engine the new canon depends on, at an exact version, and what it installs from npm with it. */
	engine: Engine;
}

const TEMPLATE = fileURLToPath(new URL('../template/', import.meta.url));
const CANON = 'packages/canon';

// Not the address of a clone: gh cuts `.git` off, `repository.url` of the package would keep it, and npm compares them.
const REPO_NAME = /^[a-z0-9][\w-]*\/(?!\.{1,2}$)[\w.-]+(?<!\.git)$/i;
// The README fills in `<command>-canon-bot` as the name of the App, and GitHub allows it 34 characters.
const MAX_COMMAND = 34 - '-canon-bot'.length;
// What the setup action accepts as its input `registry`.
const REGISTRY = /^[A-Za-z0-9.-]+(:[0-9]+)?(\/[A-Za-z0-9._~-]+)*$/;
const GITHUB_PACKAGES = 'npm.pkg.github.com';

const scopeOf = (name: string): string | undefined => /^(@[^/]+)\//.exec(name)?.[1];
const ownerOf = (repo: string): string => repo.slice(0, repo.indexOf('/'));
/** The names of the secrets start with it: the command in upper case, a hyphen as an underscore. */
const secretPrefix = (command: string): string => command.toUpperCase().replaceAll('-', '_');

/** The values go into JSON, YAML, URLs and shell lines as they are, so each one is held to a safe set of characters. */
export function checkCreateOptions(o: CreateOptions): void {
	const refuse = (flag: string, wanted: string, value: string): never =>
		usage(`--${flag} must be ${wanted}, got: ${JSON.stringify(value)}`);
	if (!PACKAGE_NAME.test(o.package)) {
		refuse('package', 'an npm package name such as @acme/canon', o.package);
	}
	if (!COMMAND_NAME.test(o.command)) {
		refuse(
			'command',
			'lower-case letters, digits and single hyphens, starting with a letter',
			o.command,
		);
	}
	if (o.command.length > MAX_COMMAND) {
		refuse(
			'command',
			`at most ${MAX_COMMAND} characters (GitHub allows 34 in the name of the App, <command>-canon-bot)`,
			o.command,
		);
	}
	if (`${secretPrefix(o.command)}_`.startsWith('GITHUB_')) {
		refuse(
			'command',
			'a name GitHub allows in secrets (they cannot start with GITHUB_)',
			o.command,
		);
	}
	if (!REPO_NAME.test(o.repo)) {
		refuse('repo', 'a GitHub repository such as acme/canon, without .git at the end', o.repo);
	}
	if (o.registry === undefined) return;
	if (!REGISTRY.test(o.registry)) {
		refuse(
			'registry',
			'a host without a scheme and a trailing /, such as npm.pkg.github.com',
			o.registry,
		);
	}
	const scope = scopeOf(o.package);
	if (scope === undefined) usage('--registry needs a scoped package name such as @acme/canon');
	// The registry of a scope serves all of it, and neither the engine nor what it depends on is there.
	const names = [o.engine.name, ...Object.keys(o.engine.dependencies)];
	const onNpm = names.find((name) => scopeOf(name) === scope);
	if (onNpm !== undefined) {
		const role = onNpm === o.engine.name ? 'the engine of the canon' : 'a dependency of the engine';
		usage(
			`--registry cannot take ${scope}: ${role}, ${onNpm}, is on npm in that scope, and consumers would look for it in ${o.registry}`,
		);
	}
	const [host = ''] = o.registry.toLowerCase().split(/[:/]/);
	if (host === GITHUB_PACKAGES && `@${ownerOf(o.repo).toLowerCase()}` !== scope) {
		usage(
			`GitHub Packages serves ${scope} only from repositories of ${scope.slice(1)}, got: ${o.repo}`,
		);
	}
}

function checkEmpty(dir: string): void {
	if (!existsSync(dir)) return;
	if (!statSync(dir).isDirectory()) usage(`${dir} is not a directory`);
	if (readdirSync(dir).length > 0) usage(`${dir} is not empty`);
}

/** The marks of the template and their values; undefined — this canon has none, and its files do not ask for it. */
function valuesOf(o: CreateOptions): Record<string, string | undefined> {
	const scope = scopeOf(o.package);
	return {
		package: o.package,
		scope,
		own: scope === undefined ? o.package : `${scope}/`,
		command: o.command,
		prefix: secretPrefix(o.command),
		repo: o.repo,
		owner: ownerOf(o.repo),
		registry: o.registry === undefined ? undefined : lowerHost(o.registry),
		engine: o.engine.name,
		version: o.engine.version,
	};
}

/** Replaces every mark: a name in upper case between double underscores. An unknown one is an error of the template. */
export function render(text: string, values: Record<string, string | undefined>): string {
	return text.replace(/__([A-Z]+)__/g, (token, upper: string) => {
		const name = upper.toLowerCase();
		const value = Object.hasOwn(values, name) ? values[name] : undefined;
		if (value === undefined) throw new Error(`the template has no value for ${token}`);
		return value;
	});
}

// A host does not differ by case, and the key of its token in an npmrc does: npm looks for the lower-case one.
const lowerHost = (registry: string): string =>
	registry.replace(/^[^/]+/, (host) => host.toLowerCase());

/** Path in the new repository → text. A name with a leading dot has `_` instead in the template: npm drops .gitignore. */
function renderTemplate(o: CreateOptions): Map<string, string> {
	const values = valuesOf(o);
	const files = new Map<string, string>();
	for (const layer of ['common', o.registry === undefined ? 'public' : 'closed']) {
		const root = join(TEMPLATE, layer);
		for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
			if (!entry.isFile()) continue;
			const source = join(entry.parentPath, entry.name);
			const path = render(relative(root, source), values)
				.split(sep)
				.map((part) => part.replace(/^_/, '.'))
				.join('/');
			files.set(path, render(readFileSync(source, 'utf8'), values));
		}
	}
	return files;
}

/** Writes the repository and returns the written paths, sorted. Every refusal comes before the first write. */
export function createCanon(o: CreateOptions): string[] {
	checkCreateOptions(o);
	checkEmpty(o.dir);
	const files = renderTemplate(o);
	const write = (path: string, text: string) => {
		mkdirSync(dirname(join(o.dir, path)), { recursive: true });
		writeFileSync(join(o.dir, path), text);
	};
	for (const [path, text] of files) write(path, text);
	const schema = `${CANON}/schema.json`;
	write(schema, schemaText(join(o.dir, CANON)));
	return [...files.keys(), schema].sort();
}
