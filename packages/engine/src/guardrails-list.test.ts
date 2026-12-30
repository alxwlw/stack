import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { GUARDRAIL_TOOLS } from './guardrails-list.ts';
import { PROTO_GUARDRAIL_TOOLS } from './guardrails-port.ts';
import { launchEnvironment } from './guardrails-walk.ts';
import { ROOT } from './testkit.ts';

const names: string[] = GUARDRAIL_TOOLS.map((t) => t.name);

describe('GUARDRAIL_TOOLS', () => {
	test('the order of the list', () => {
		expect(names).toStrictEqual([
			'actionlint',
			'shellcheck',
			'gitleaks',
			'hadolint',
			'markdownlint-cli2',
			'yamllint',
		]);
	});

	test('proto tools are derived from the list', () => {
		expect([...PROTO_GUARDRAIL_TOOLS]).toStrictEqual([
			'actionlint',
			'shellcheck',
			'gitleaks',
			'hadolint',
		]);
	});

	test('names are unique, the companion is a list entry', () => {
		expect(new Set(names).size).toBe(names.length);
		const companions = GUARDRAIL_TOOLS.flatMap((t) => ('companion' in t ? [t.companion] : []));
		expect(companions).toStrictEqual(['shellcheck']);
		for (const companion of companions) expect(names).toContain(companion);
	});
});

describe('launch environment of the full list', () => {
	test('cleaned variables are stripped, foreign ones stay, five neutral GIT_CONFIG_* pairs follow a foreign one, the input is intact', () => {
		const input = Object.freeze({
			PATH: '/usr/bin:/bin',
			HOME: '/home/run',
			ACTIONLINT_BIN: '/x/actionlint',
			GITLEAKS_BIN: '/x/gitleaks',
			HADOLINT_BIN: '/x/hadolint',
			UV_BIN: '/x/uv',
			HADOLINT_IGNORE: 'DL3000',
			SHELLCHECK_OPTS: '-x',
			GITLEAKS_CONFIG: 'a',
			GITLEAKS_CONFIG_TOML: 'b',
			YAMLLINT_CONFIG_FILE: 'c',
			UV_OFFLINE: '1',
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: 'acme.key',
			GIT_CONFIG_VALUE_0: 'x',
		});
		const before = { ...input };
		expect(launchEnvironment(GUARDRAIL_TOOLS, input)).toStrictEqual({
			PATH: '/usr/bin:/bin',
			HOME: '/home/run',
			ACTIONLINT_BIN: '/x/actionlint',
			GITLEAKS_BIN: '/x/gitleaks',
			UV_BIN: '/x/uv',
			UV_OFFLINE: '1',
			GIT_CONFIG_COUNT: '6',
			GIT_CONFIG_KEY_0: 'acme.key',
			GIT_CONFIG_VALUE_0: 'x',
			GIT_CONFIG_KEY_1: 'color.ui',
			GIT_CONFIG_VALUE_1: 'never',
			GIT_CONFIG_KEY_2: 'color.diff',
			GIT_CONFIG_VALUE_2: 'never',
			GIT_CONFIG_KEY_3: 'format.pretty',
			GIT_CONFIG_VALUE_3: 'medium',
			GIT_CONFIG_KEY_4: 'log.date',
			GIT_CONFIG_VALUE_4: 'default',
			GIT_CONFIG_KEY_5: 'log.abbrevCommit',
			GIT_CONFIG_VALUE_5: 'false',
		});
		expect(input).toStrictEqual(before);
	});
});

// An import cycle shows only in a fresh process: `bun test` loads modules in its own order and hides
// an entry that the first loaded module reached before its initialization.
const SRC = join(ROOT, 'packages', 'engine', 'src');
const modules = readdirSync(SRC)
	.filter((f) => /^guardrails.*\.ts$/.test(f) && !f.endsWith('.test.ts'))
	.sort();

describe('every group module loads first', () => {
	test('the module list is not empty and holds the port and the list', () => {
		expect(modules).toContain('guardrails-port.ts');
		expect(modules).toContain('guardrails-list.ts');
	});

	test.each(modules)('%s', (file) => {
		const path = join(SRC, file);
		const r = Bun.spawnSync([process.execPath, '-e', `await import(${JSON.stringify(path)})`]);
		expect({ code: r.exitCode, stderr: r.stderr.toString() }).toStrictEqual({
			code: 0,
			stderr: '',
		});
	});
});
