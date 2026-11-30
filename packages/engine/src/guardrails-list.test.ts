import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { GUARDRAIL_TOOLS } from './guardrails-list.ts';
import { PROTO_GUARDRAIL_TOOLS } from './guardrails-port.ts';
import { ROOT } from './testkit.ts';

const names: string[] = GUARDRAIL_TOOLS.map((t) => t.name);

describe('GUARDRAIL_TOOLS', () => {
	test('порядок списка', () => {
		expect(names).toStrictEqual([
			'actionlint',
			'shellcheck',
			'gitleaks',
			'hadolint',
			'markdownlint-cli2',
			'yamllint',
		]);
	});

	test('proto-инструменты выводятся из списка', () => {
		expect([...PROTO_GUARDRAIL_TOOLS]).toStrictEqual([
			'actionlint',
			'shellcheck',
			'gitleaks',
			'hadolint',
		]);
	});

	test('имена уникальны, спутник — запись списка', () => {
		expect(new Set(names).size).toBe(names.length);
		const companions = GUARDRAIL_TOOLS.flatMap((t) => ('companion' in t ? [t.companion] : []));
		expect(companions).toStrictEqual(['shellcheck']);
		for (const companion of companions) expect(names).toContain(companion);
	});
});

// Цикл импорта виден только в свежем процессе: `bun test` грузит modules в своём порядке и прячет
// запись, до инициализации которой дошёл module, загруженный первым.
const SRC = join(ROOT, 'packages', 'engine', 'src');
const modules = readdirSync(SRC)
	.filter((f) => /^guardrails.*\.ts$/.test(f) && !f.endsWith('.test.ts'))
	.sort();

describe('каждый module группы грузится первым', () => {
	test('список modules не пуст и содержит порт и список', () => {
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
