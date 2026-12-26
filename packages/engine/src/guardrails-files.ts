import { closeSync, lstatSync, openSync, readSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

import { failureReason, type GuardrailRun, type Unavailable } from './guardrails-tool.ts';
import { pinSiteKind, WORKFLOW_FILE } from './toolchain-pins.ts';

// Tracked files: `git ls-files -z` in the repository root, called as run('git', TRACKED_FILES_ARGV).
export const TRACKED_FILES_ARGV: readonly string[] = ['ls-files', '-z'];

const SHELLS = new Set(['sh', 'bash', 'dash', 'ksh']);
const SHEBANG_BYTES = 256;

export function trackedFiles(run: GuardrailRun): string[] | Unavailable {
	if (run.code !== 0) return { unavailable: failureReason(run) };
	return run.out.split('\0').filter((p) => p !== '');
}

// Regular files on disk: those deleted from the working tree, symlinks and gitlinks drop out.
export function regularFiles(root: string, paths: readonly string[]): string[] {
	return paths.filter((p) => {
		try {
			return lstatSync(join(root, p)).isFile();
		} catch {
			return false;
		}
	});
}

export function workflowFiles(paths: readonly string[]): string[] {
	return paths.filter((p) => WORKFLOW_FILE.test(p));
}

// A Dockerfile of any kind (the whole name, with a suffix or with a prefix, as in pinSiteKind) in input
// order; without SKIP: a tracked Dockerfile in any directory is input.
export function dockerfiles(paths: readonly string[]): string[] {
	return paths.filter((p) => pinSiteKind(p) === 'dockerfile');
}

// YAML files by the `yaml-files` of the canon yamllint config: the basename ends with .yaml or .yml (case
// matters), input order.
export function yamlFiles(paths: readonly string[]): string[] {
	return paths.filter((p) => /\.ya?ml$/.test(basename(p)));
}

// Markdown files by the `globs` of the canon markdownlint-cli2 config: the basename ends with .md or .mdx (case
// matters), input order.
export function markdownFiles(paths: readonly string[]): string[] {
	return paths.filter((p) => /\.mdx?$/.test(basename(p)));
}

export function isShellShebang(firstLine: string): boolean {
	if (!firstLine.startsWith('#!')) return false;
	const tokens = firstLine
		.slice(2)
		.split(/\s+/)
		.filter((t) => t !== '');
	const first = tokens[0];
	if (first === undefined) return false;
	let interpreter = basename(first);
	if (interpreter === 'env') {
		const next = tokens.slice(1).find((t) => !t.startsWith('-'));
		if (next === undefined) return false;
		interpreter = basename(next);
	}
	return SHELLS.has(interpreter);
}

function firstLineOf(path: string): string | undefined {
	let fd: number | undefined;
	try {
		fd = openSync(path, 'r');
		const buf = Buffer.alloc(SHEBANG_BYTES);
		const n = readSync(fd, buf, 0, SHEBANG_BYTES, 0);
		return buf.toString('latin1', 0, n).split('\n')[0];
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

export function shellScripts(root: string, paths: readonly string[]): string[] {
	return paths.filter((p) => {
		const ext = extname(p);
		if (ext === '.sh' || ext === '.bash') return true;
		if (ext !== '') return false;
		const line = firstLineOf(join(root, p));
		return line !== undefined && isShellShebang(line);
	});
}
