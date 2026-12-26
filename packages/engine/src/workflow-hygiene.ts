import { parseDocument } from 'yaml';

import type { Finding } from './findings.ts';
import { WORKFLOW_FILE } from './toolchain-pins.ts';

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// A key is present when its value is not null: `permissions:` without a value does not count as a key.
function has(o: Obj, key: string): boolean {
	return o[key] !== null && o[key] !== undefined;
}

function firstLine(text: string): string {
	return text.split('\n')[0] ?? '';
}

// Only `workflow_call` in `on` (a string, a list or map keys): the caller sets the group itself.
function onlyWorkflowCall(on: unknown): boolean {
	if (typeof on === 'string') return on === 'workflow_call';
	if (Array.isArray(on)) return on.length > 0 && on.every((t) => t === 'workflow_call');
	if (isObj(on)) {
		const keys = Object.keys(on);
		return keys.length === 1 && keys[0] === 'workflow_call';
	}
	return false;
}

// A top-level key or one in each job: a part of the message or undefined.
function topOrJobs(name: string, root: Obj, jobs: [string, Obj][]): string | undefined {
	if (has(root, name)) return undefined;
	if (jobs.length === 0) return `${name} (top level)`;
	const bare = jobs.filter(([, job]) => !has(job, name)).map(([id]) => id);
	if (bare.length === 0) return undefined;
	return `${name} (top level, or in ${bare.join(', ')})`;
}

function check(path: string, text: string): Finding | undefined {
	const finding = (message: string): Finding => ({
		code: 'workflow-hygiene',
		target: path,
		message,
	});
	const doc = parseDocument(text);
	const error = doc.errors[0];
	if (error) return finding(`cannot read: ${firstLine(error.message)}`);
	let root: unknown;
	try {
		root = doc.toJS();
	} catch (e) {
		return finding(`cannot read: ${firstLine(e instanceof Error ? e.message : String(e))}`);
	}
	if (!isObj(root)) return finding('cannot read: not a mapping');
	const jobs: [string, Obj][] = isObj(root.jobs)
		? Object.entries(root.jobs).map(([id, job]): [string, Obj] => [id, isObj(job) ? job : {}])
		: [];
	const timeouts = jobs
		.filter(([, job]) => !Object.hasOwn(job, 'uses') && !has(job, 'timeout-minutes'))
		.map(([id]) => id);
	const parts = [
		timeouts.length > 0 ? `timeout-minutes (${timeouts.join(', ')})` : undefined,
		topOrJobs('permissions', root, jobs),
		onlyWorkflowCall(root.on) ? undefined : topOrJobs('concurrency', root, jobs),
	].filter((p): p is string => p !== undefined);
	return parts.length > 0 ? finding(`missing ${parts.join('; ')}`) : undefined;
}

export function checkWorkflowHygiene(files: ReadonlyMap<string, string>): Finding[] {
	return [...files.keys()]
		.filter((path) => WORKFLOW_FILE.test(path))
		.toSorted()
		.flatMap((path) => check(path, files.get(path) as string) ?? []);
}
