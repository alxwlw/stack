import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { fakeBin, ROOT } from '../packages/engine/src/testkit.ts';

// The text of a health-url probe on a non-2xx answer. A separate file: sidecar-action.test.ts is at the 800-line limit.

// The real binary, not the proto shim: the step environment is built from scratch.
const NODE = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).stdout.trim();

test('sidecar: health-url answers non-2xx for the whole timeout, the refusal holds the HTTP status', async () => {
	using server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		fetch: () => new Response('x', { status: 503 }),
	});
	// Runner on the machine: the network inspect refuses, the container runs, the port leads to the test server.
	const docker = `
case "$1 $*" in
container\\ *State*) echo 'true 0' ;;
container\\ *) exit 1 ;;
port\\ *) echo '127.0.0.1:${server.port}' ;;
esac
`;
	const dir = mkdtempSync(join(tmpdir(), 'stack-sidecar-probe-'));
	const proc = Bun.spawn([NODE, join(ROOT, '.github/actions/sidecar/main.mjs')], {
		env: {
			PATH: `${fakeBin({ docker }).path}:/usr/bin:/bin`,
			GITHUB_STATE: join(dir, 'state'),
			GITHUB_OUTPUT: join(dir, 'output'),
			INPUT_IMAGE: 'app',
			INPUT_PORT: '80',
			INPUT_TIMEOUT: '1',
			'INPUT_HEALTH-URL': '/ready',
		},
		stdout: 'pipe',
	});
	expect(await new Response(proc.stdout).text()).toContain(
		'::error::sidecar: the container is not ready after 1 s; last probe: HTTP status 503\n',
	);
});
