import { expect, test } from 'bun:test';

import { actionlintTool } from './guardrails-actionlint.ts';
import { binVar, locateTool, protoBinPath, repoPins } from './guardrails-bin.ts';
import { gitleaksTool } from './guardrails-gitleaks.ts';
import { type GuardrailLaunch } from './guardrails-port.ts';
import { shellcheckTool } from './guardrails-shellcheck.ts';
import { type GuardrailRun } from './guardrails-tool.ts';
import { fakeGuardrailRunner, type GuardrailRow, ROOT } from './testkit.ts';
import { keyOf, parts, ROOT_PINS, walkReal } from './testkit-walk.ts';

// A fake group port with a journal; a launch also carries the call env over the group env.
function locator(table: Record<string, GuardrailRow>, env: NodeJS.ProcessEnv = {}) {
	const fake = fakeGuardrailRunner(table);
	const launch: GuardrailLaunch = (cmd, argv, cwd, extra) =>
		fake.run(cmd, argv, cwd, { ...env, ...extra });
	return { calls: fake.calls, env, launch };
}

const ok = (out: string): GuardrailRun => ({ code: 0, out, err: '' });
const PINS = { actionlint: '1.7.12', shellcheck: '0.11.0' };
const SC_OUT = 'ShellCheck - shell script analysis tool\nversion: 0.11.0\nlicense: GPL\n';
const AGENT_LINE =
	'{"type":"message","message":"Detected an AI agent environment, printing as NDJSON. Trace logs are written to stderr, while user-facing logs are written to stdout."}';

test('repoPins: pins, missing file, broken TOML', () => {
	const pins = repoPins(
		'actionlint = "1.7.12"\nshellcheck = "0.11.0"\n[plugins]\nx = "file://y"\n',
	);
	expect(pins).toEqual(PINS);
	expect(repoPins(undefined)).toEqual({ unavailable: '.prototools is missing' });
	const bad = repoPins('actionlint = ');
	expect('unavailable' in bad && bad.unavailable.startsWith('.prototools does not parse: ')).toBe(
		true,
	);
});

test('binVar: the variable name', () => {
	expect(binVar('actionlint')).toBe('ACTIONLINT_BIN');
	expect(binVar('shellcheck')).toBe('SHELLCHECK_BIN');
});

test('protoBinPath: a bare path, NDJSON, errors', () => {
	expect(protoBinPath(ok('/p/actionlint\n'))).toBe('/p/actionlint');
	expect(protoBinPath(ok(`${AGENT_LINE}\n{"type":"message","message":"/p/actionlint"}\n`))).toBe(
		'/p/actionlint',
	);
	const untrusted =
		'Unable to proceed, the plugin for actionlint is configured in /r/.prototools, which has not been trusted, so it was not loaded.';
	const ndjsonError = `${AGENT_LINE}\n${JSON.stringify({
		type: 'error',
		code: 'proto::tool::untrusted_plugin',
		message: `${untrusted}\n\nReview the config, then trust it with proto trust /r/.prototools`,
	})}\n`;
	expect(protoBinPath({ code: 1, out: ndjsonError, err: '' })).toEqual({ unavailable: untrusted });
	expect(
		protoBinPath({
			code: 1,
			out: '',
			err: 'Error: proto::locate::missing_executable\n\n  × Unable to find …\n',
		}),
	).toEqual({ unavailable: 'Error: proto::locate::missing_executable' });
	// An error message with an empty first line: the reason comes from failureReason, not from the empty line.
	expect(protoBinPath({ code: 1, out: '{"type":"error","message":"\\nx"}\n', err: '' })).toEqual({
		unavailable: 'exited with 1',
	});
	expect('unavailable' in (protoBinPath(ok('')) as object)).toBe(true);
	expect('unavailable' in (protoBinPath(ok('{not json\n')) as object)).toBe(true);
});

test('locateTool: no pin or unreadable pins, the port is not called', () => {
	const a = locator({});
	expect(locateTool(shellcheckTool.binary, { actionlint: '1.7.12' }, a.env, a.launch)).toEqual({
		unavailable: '.prototools has no shellcheck pin',
	});
	expect(a.calls.map(keyOf)).toEqual([]);
	const b = locator({});
	expect(
		locateTool(shellcheckTool.binary, { unavailable: '.prototools is missing' }, b.env, b.launch),
	).toEqual({
		unavailable: '.prototools is missing',
	});
	expect(b.calls.map(keyOf)).toEqual([]);
});

test('locateTool: path from the variable, proto is not called; an empty variable means proto bin', () => {
	const a = locator({ '/x/sc --version': ok(SC_OUT) }, { SHELLCHECK_BIN: '/x/sc' });
	expect(locateTool(shellcheckTool.binary, PINS, a.env, a.launch)).toEqual({
		bin: '/x/sc',
		version: '0.11.0',
	});
	expect(a.calls.map(keyOf)).toEqual(['/x/sc --version']);
	const b = locator(
		{ 'proto bin shellcheck': ok('/p/sc\n'), '/p/sc --version': ok(SC_OUT) },
		{ SHELLCHECK_BIN: '' },
	);
	expect(locateTool(shellcheckTool.binary, PINS, b.env, b.launch)).toEqual({
		bin: '/p/sc',
		version: '0.11.0',
	});
	expect(b.calls.map(keyOf)).toEqual(['proto bin shellcheck', '/p/sc --version']);
});

test('locateTool: proto returns an NDJSON path, the version matches', () => {
	const { env, launch, calls } = locator({
		'proto bin actionlint': ok(`${AGENT_LINE}\n{"type":"message","message":"/p/actionlint"}\n`),
		'/p/actionlint -version': ok('1.7.12\nbuilt with go\n'),
	});
	expect(locateTool(actionlintTool.binary, PINS, env, launch)).toEqual({
		bin: '/p/actionlint',
		version: '1.7.12',
	});
	expect(calls.map(keyOf)).toEqual(['proto bin actionlint', '/p/actionlint -version']);
});

test('locateTool: proto returns another version than the pin (untrusted .prototools)', () => {
	const { env, launch } = locator({
		'proto bin actionlint': ok('/p/actionlint\n'),
		'/p/actionlint -version': ok('1.7.12\n'),
	});
	expect(locateTool(actionlintTool.binary, { actionlint: '1.7.11' }, env, launch)).toEqual({
		unavailable: 'actionlint 1.7.12 at /p/actionlint, .prototools pins 1.7.11',
	});
});

test('locateTool: a stale variable — a version and a path that does not run', () => {
	const old = locator({ '/x/sc --version': ok('version: 0.10.0\n') }, { SHELLCHECK_BIN: '/x/sc' });
	expect(locateTool(shellcheckTool.binary, PINS, old.env, old.launch)).toEqual({
		unavailable: 'shellcheck 0.10.0 at /x/sc, .prototools pins 0.11.0 (from SHELLCHECK_BIN)',
	});
	const gone = locator(
		{ '/x/sc --version': { code: -1, out: '', err: '/x/sc: spawnSync /x/sc ENOENT' } },
		{ SHELLCHECK_BIN: '/x/sc' },
	);
	expect(locateTool(shellcheckTool.binary, PINS, gone.env, gone.launch)).toEqual({
		unavailable: 'SHELLCHECK_BIN=/x/sc: /x/sc: spawnSync /x/sc ENOENT',
	});
});

test('locateTool: proto fails; the probe prints garbage; the probe without a variable fails', () => {
	const a = locator({
		'proto bin actionlint': { code: 1, out: '', err: 'Error: proto::boom\n' },
	});
	expect(locateTool(actionlintTool.binary, PINS, a.env, a.launch)).toEqual({
		unavailable: 'proto bin actionlint: Error: proto::boom',
	});
	const b = locator({
		'proto bin actionlint': ok('/p/actionlint\n'),
		'/p/actionlint -version': ok('hello\n'),
	});
	expect(locateTool(actionlintTool.binary, PINS, b.env, b.launch)).toEqual({
		unavailable: '/p/actionlint printed no actionlint version',
	});
	const c = locator({
		'proto bin actionlint': ok('/p/actionlint\n'),
		'/p/actionlint -version': { code: 3, out: '', err: '' },
	});
	expect(locateTool(actionlintTool.binary, PINS, c.env, c.launch)).toEqual({
		unavailable: '/p/actionlint: exited with 3',
	});
});

const GL_PIN = ROOT_PINS.gitleaks ?? '';

test('gitleaks: the variable name and the version probe — the first line of `version`', () => {
	expect(binVar('gitleaks')).toBe('GITLEAKS_BIN');
});

test('locateTool gitleaks: the probe is `version`, a version other than the pin is unavailable', () => {
	const a = locator({ '/x/gl version': ok(`${GL_PIN}\n`) }, { GITLEAKS_BIN: '/x/gl' });
	expect(locateTool(gitleaksTool.binary, { gitleaks: GL_PIN }, a.env, a.launch)).toEqual({
		bin: '/x/gl',
		version: GL_PIN,
	});
	expect(a.calls.map(keyOf)).toEqual(['/x/gl version']);
	const b = locator({ '/x/gl version': ok('0.0.1\n') }, { GITLEAKS_BIN: '/x/gl' });
	expect(locateTool(gitleaksTool.binary, { gitleaks: GL_PIN }, b.env, b.launch)).toEqual({
		unavailable: `gitleaks 0.0.1 at /x/gl, .prototools pins ${GL_PIN} (from GITLEAKS_BIN)`,
	});
});

test('lookup on real proto through the walk: without <NAME>_BIN `proto bin` runs, the version is the root pin', () => {
	const { out, leftovers, runs } = walkReal([actionlintTool, shellcheckTool], ROOT, {
		env: { ACTIONLINT_BIN: '', SHELLCHECK_BIN: '' },
	});
	const part = parts(out).tools[0]?.part;
	if (part === undefined || !('version' in part)) throw new Error(JSON.stringify(part));
	expect(part.version).toBe(ROOT_PINS.actionlint ?? '');
	expect(
		runs.filter((r) => r.cmd === 'proto').map((r) => [r.argv.join(' '), r.code]),
	).toStrictEqual([
		['bin actionlint', 0],
		['bin shellcheck', 0],
	]);
	expect(leftovers).toStrictEqual([]);
}, 30_000);
