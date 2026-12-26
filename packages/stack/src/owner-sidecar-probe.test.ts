import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { fakeBin, ROOT } from '../../engine/src/testkit.ts';

// Текст пробы health-url при ответе не 2xx. Отдельный файл: owner-sidecar-action.test.ts у предела в 800 строк.

// Настоящий бинарь, а не шим proto: окружение шага собрано с нуля.
const NODE = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).stdout.trim();

test('sidecar: health-url отвечает не 2xx весь timeout — в отказе статус HTTP', async () => {
	using server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		fetch: () => new Response('x', { status: 503 }),
	});
	// Раннер на машине: inspect сетей отказывает, контейнер идёт, порт ведёт на сервер теста.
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
