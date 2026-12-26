// The root of the temporary directories of the Guardrails group from the run environment: the runtime's temporary
// directory rule under bun 1.4.5.
// The group reads no global state of the runtime, so the root is taken from the environment object the caller
// gave and is computed at every directory creation.
export function tmpRoot(env: NodeJS.ProcessEnv): string {
	const path = env.TMPDIR || env.TMP || env.TEMP || '/tmp';
	return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}
