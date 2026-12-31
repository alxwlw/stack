// An npm registry on loopback that serves the packages installed in the working tree: no network and no released
// version, so the versions are those of the tree. It lives in the process of the caller: a command that asks it has to
// be spawned asynchronously.
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

type Manifest = {
	name: string;
	version: string;
	dependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
};
type Installed = { dir: string; manifest: Manifest };

// The directory of a dependency of the package in `from`, found as Node finds it: the nearest node_modules upwards.
// In the store of pnpm that is the directory next to the package.
function dependencyDir(from: string, name: string): string | undefined {
	for (let at = from; ; at = dirname(at)) {
		const found = join(at, 'node_modules', name);
		if (existsSync(join(found, 'package.json'))) return realpathSync(found);
		if (dirname(at) === at) return undefined;
	}
}

// The packages in `roots` and all they depend on, by name and version. An optional dependency that is not installed
// (a binary for another platform) is taken out of the manifest, so that no client asks for it.
function installedClosure(roots: readonly string[]): Map<string, Map<string, Installed>> {
	const found = new Map<string, Map<string, Installed>>();
	const add = (dir: string): void => {
		const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;
		const versions = found.get(manifest.name) ?? new Map<string, Installed>();
		if (versions.has(manifest.version)) return;
		const optional: Record<string, string> = {};
		versions.set(manifest.version, {
			dir,
			manifest: { ...manifest, optionalDependencies: optional },
		});
		found.set(manifest.name, versions);
		for (const name of Object.keys(manifest.dependencies ?? {})) {
			const at = dependencyDir(dir, name);
			if (at === undefined) throw new Error(`${manifest.name}: ${name} is not installed`);
			add(at);
		}
		for (const [name, range] of Object.entries(manifest.optionalDependencies ?? {})) {
			const at = dependencyDir(dir, name);
			if (at === undefined) continue;
			optional[name] = range;
			add(at);
		}
	};
	for (const root of roots) add(realpathSync(root));
	return found;
}

// The archive npm would publish: `bun pm pack` honours `files`. It is written to `file`, nothing into the package.
async function pack(dir: string, file: string): Promise<Blob> {
	const packed = Bun.spawn(
		[process.execPath, 'pm', 'pack', '--ignore-scripts', '--quiet', '--filename', file],
		{ cwd: dir, stdout: 'ignore', stderr: 'pipe' },
	);
	const [code, err] = await Promise.all([packed.exited, new Response(packed.stderr).text()]);
	if (code !== 0) throw new Error(`bun pm pack in ${dir}: code ${code}\n${err}`);
	return Bun.file(file);
}

/** A registry of the packages installed in `roots` and of their dependencies; any other path is a 404. */
export function serveInstalled(roots: readonly string[]): { url: string; stop(): void } {
	const packages = installedClosure(roots);
	const archives = mkdtempSync(join(tmpdir(), 'stack-registry-'));
	let packed = 0;
	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		async fetch(request): Promise<Response> {
			// `/<name>` is the packument, `/<name>/-/<version>.tgz` the archive.
			const path = decodeURIComponent(new URL(request.url).pathname).slice(1);
			const [name = '', archive] = path.split('/-/');
			const versions = packages.get(name);
			if (versions === undefined) return new Response(null, { status: 404 });
			if (archive !== undefined) {
				const installed = versions.get(archive.slice(0, -'.tgz'.length));
				if (installed === undefined) return new Response(null, { status: 404 });
				return new Response(await pack(installed.dir, join(archives, `${(packed += 1)}.tgz`)));
			}
			return Response.json({
				name,
				'dist-tags': { latest: [...versions.keys()].at(-1) },
				versions: Object.fromEntries(
					[...versions].map(([version, { manifest }]) => [
						version,
						{
							...manifest,
							dist: { tarball: `${new URL(request.url).origin}/${name}/-/${version}.tgz` },
						},
					]),
				),
			});
		},
	});
	return { url: `http://127.0.0.1:${server.port}`, stop: () => void server.stop(true) };
}
