// The registry and the token of a package as the npmrc of the job says them: the file NPM_CONFIG_USERCONFIG names,
// which the setup action writes and bunx, pnpm and npm read. Imports only `node:*`: the publishing and rollout jobs
// run without installing dependencies.
import { existsSync, readFileSync } from 'node:fs';

export interface RegistryTarget {
	readonly url: string; // https://npm.pkg.github.com — no trailing slash
	readonly token?: string; // value, already taken from the environment
}

export interface Npmrc {
	forPackage(name: string): RegistryTarget; // the scope's registry, else `registry=`, else https://registry.npmjs.org
	forUrl(url: string): RegistryTarget; // the same url with the token of its host and path
	scopeRegistry(name: string): string | undefined; // the registry the scope of the name has, if it has one
}

const NPM_REGISTRY = 'https://registry.npmjs.org';

// `${NAME}`, or `${NAME?}` for "empty when unset" (npm's env-replace).
const REFERENCE = /\$\{([^${}?]+)(\?)?\}/g;

/** A key or a value as npm's ini reads it: quotes are removed, unquoted text ends at `;` or `#`. */
function unquote(raw: string): string {
	const text = raw.trim();
	const quote = text[0];
	if ((quote === '"' || quote === "'") && text.endsWith(quote)) return text.slice(1, -1);
	return (/^(?:\\.|[^;#])*/.exec(text)?.[0] ?? '').replace(/\\([;#\\])/g, '$1').trim();
}

export function parseNpmrc(text: string, env: NodeJS.ProcessEnv): Npmrc {
	// An unset variable stays as written, as in npm: a registry with it fails loudly instead of giving way to the
	// public one.
	const expand = (value: string) =>
		value.replace(REFERENCE, (whole, name: string, optional?: string) => {
			return env[name] ?? (optional === undefined ? whole : '');
		});
	const entries = new Map<string, string>();
	for (const line of text.split(/[\r\n]+/)) {
		const at = line.indexOf('=');
		// A comment line needs no check of its own: unquote leaves nothing of a key that starts with `;` or `#`.
		if (at < 0) continue;
		// The last line of a key wins, as in npm and pnpm.
		entries.set(expand(unquote(line.slice(0, at))), expand(unquote(line.slice(at + 1))));
	}

	const forUrl = (url: string): RegistryTarget => {
		const trimmed = url.replace(/\/+$/, '');
		const { host, pathname } = new URL(trimmed);
		// npm's walk from the full path up to the host: `//host/a/`, `//host/a`, `//host/`, `//host`.
		let key = `//${host}${pathname.replace(/\/*$/, '/')}`;
		while (key.length > 2) {
			const token = entries.get(`${key}:_authToken`);
			if (token) {
				// A reference left in the value means its variable is unset: there is no token.
				return token.search(REFERENCE) < 0 ? { url: trimmed, token } : { url: trimmed };
			}
			key = key.replace(/(?:[^/]+|\/)$/, '');
		}
		return { url: trimmed };
	};

	const scopeRegistry = (name: string): string | undefined => {
		const scope = name.startsWith('@') ? name.slice(0, name.indexOf('/')) : undefined;
		const scoped = scope === undefined ? undefined : entries.get(`${scope}:registry`);
		return scoped ? forUrl(scoped).url : undefined;
	};

	return {
		forUrl,
		scopeRegistry,
		forPackage(name) {
			return forUrl(scopeRegistry(name) || entries.get('registry') || NPM_REGISTRY);
		},
	};
}

/** The npmrc of the job: the file NPM_CONFIG_USERCONFIG names; without the variable or the file, npm's registry for all. */
export function jobNpmrc(env: NodeJS.ProcessEnv): Npmrc {
	const file = env.NPM_CONFIG_USERCONFIG;
	return parseNpmrc(file && existsSync(file) ? readFileSync(file, 'utf8') : '', env);
}
