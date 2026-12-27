// The names the engine derives from the canon command. No imports: any module, publish and rollout included, can use it.

/** A canon command: it becomes part of a branch, a file name, a script name and, in upper case, of secret names. */
export const COMMAND_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export function syncBranch(command: string, version: string): string {
	return `${command}/v${version}`;
}

/** The X.Y.Z of a sync branch of this command; undefined — not such a branch. */
export function syncBranchVersion(command: string, head: string): string | undefined {
	const prefix = syncBranch(command, '');
	if (!head.startsWith(prefix)) return undefined;
	const version = head.slice(prefix.length);
	return /^\d+\.\d+\.\d+$/.test(version) ? version : undefined;
}

export function postSyncScript(command: string): string {
	return `${command}:post-sync`;
}

export function syncWorkflow(command: string): string {
	return `${command}-sync.yml`;
}
