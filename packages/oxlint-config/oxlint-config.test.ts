/**
 * Preset regression suite: runs the REAL oxlint CLI against `fixtures/` with
 * each shipped preset and asserts the exact diagnostics — including a
 * consumer-simulation config that extends the nest preset from another
 * directory (the `node_modules` consumption shape).
 *
 * Run: `bun test packages/oxlint-config` (or `moon run oxlint-config:test`).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

const PKG = import.meta.dir;
const OXLINT_BIN = join(PKG, 'node_modules', '.bin', 'oxlint');
const FIXTURES = join(PKG, 'fixtures');

interface Diagnostic {
	message: string;
	code: string;
	severity: string;
	filename: string;
}

function run(config: string, files: string[], extraArgs: string[] = []): Diagnostic[] {
	const res = spawnSync(
		OXLINT_BIN,
		['--config', join(PKG, config), '--format', 'json', ...extraArgs, ...files],
		{ encoding: 'utf8', cwd: PKG },
	);
	// exit 1 = diagnostics found (expected); >1 = crash / config parse error.
	// Контекст в сообщении — не украшение: перемежающийся провал этого файла однажды не удалось
	// разобрать именно потому, что `JSON.parse` падал голым SyntaxError без вывода процесса.
	const ctx = `status=${res.status} signal=${res.signal}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`;
	expect(res.status, ctx).not.toBeNull();
	expect(res.status as number, ctx).toBeLessThanOrEqual(1);
	let parsed: { diagnostics: Diagnostic[] };
	try {
		parsed = JSON.parse(res.stdout) as { diagnostics: Diagnostic[] };
	} catch (err) {
		throw new Error(`oxlint не отдал JSON: ${err instanceof Error ? err.message : err}\n${ctx}`);
	}
	return parsed.diagnostics;
}

test('nest preset flags the defaulted ctor param without @Optional', () => {
	const hits = run('nest.jsonc', [join(FIXTURES, 'nest-di.ts')]);
	const di = hits.filter((d) => d.code === 'stack(require-nest-di-decorator)');
	expect(di).toHaveLength(1);
	expect(di[0]?.message).toContain('"inner"');
	expect(di[0]?.message).toContain('BadService');
}, 30_000);

test('пресет nest не переводит внедряемые по типу классы в import type', () => {
	const file = join(FIXTURES, 'nest-type-import.ts');
	const isCti = (d: Diagnostic): boolean => d.code.includes('consistent-type-imports');
	// Контроль: правило живо в node — иначе тест ниже ничего не доказывает.
	expect(run('node.jsonc', [file]).filter(isCti)).toHaveLength(1);
	expect(run('nest.jsonc', [file]).filter(isCti)).toHaveLength(0);
}, 30_000);

test('node preset enforces the canon naming convention (case-transform parity)', () => {
	const hits = run('node.jsonc', [join(FIXTURES, 'naming.ts')]);
	const naming = hits.filter((d) => d.code === 'stack(naming-convention)');
	const messages = naming.map((h) => h.message).sort();
	expect(messages).toHaveLength(3);
	expect(messages.some((m) => m.includes("'badFunctionName_x'"))).toBe(true);
	expect(messages.some((m) => m.includes("'badIface'"))).toBe(true);
	expect(messages.some((m) => m.includes("'NestedPascal'"))).toBe(true);
}, 30_000);

test('node preset spares naming in out-of-program files (disableTypeChecked parity)', () => {
	const hits = run('node.jsonc', [join(FIXTURES, 'vitest.config.ts')]);
	expect(hits.filter((d) => d.code === 'stack(naming-convention)')).toHaveLength(0);
}, 30_000);

test('base preset spares require() in .cjs shims', () => {
	const hits = run('base.jsonc', [join(FIXTURES, 'local-shim.cjs')]);
	expect(hits.filter((d) => d.code.includes('no-require-imports'))).toHaveLength(0);
}, 30_000);

test('base больше не проверяет TSDoc — правило живёт в оверлее library', () => {
	const hits = run('base.jsonc', [join(FIXTURES, 'tsdoc.ts')]);
	expect(hits.filter((d) => d.code === 'stack(tsdoc-syntax)')).toEqual([]);
}, 30_000);

const LIBRARY = join('fixtures', 'consumer', '.oxlintrc.library.jsonc');

test('оверлей library поверх пресета проверяет TSDoc', () => {
	const hits = run(LIBRARY, [join(FIXTURES, 'tsdoc.ts')]);
	const messages = hits.filter((d) => d.code === 'stack(tsdoc-syntax)').map((h) => h.message);
	expect(messages.some((m) => m.includes('tsdoc-param-tag-with-invalid-type'))).toBe(true);
	expect(messages.some((m) => m.includes('tsdoc-undefined-tag'))).toBe(true);
}, 30_000);

test('tsdoc-syntax берёт теги из ближайшего tsdoc.json', () => {
	const hits = run(LIBRARY, [join(FIXTURES, 'tsdoc-config', 'custom-tag.ts')]);
	const messages = hits.filter((d) => d.code === 'stack(tsdoc-syntax)').map((d) => d.message);
	expect(messages.filter((m) => m.includes('@lintignore'))).toEqual([]);
	expect(messages.filter((m) => m.includes('tsdoc-undefined-tag'))).toHaveLength(1);
}, 30_000);

test('tsdoc-syntax: битый tsdoc.json — одна диагностика, oxlint не падает', () => {
	const hits = run(LIBRARY, [join(FIXTURES, 'tsdoc-config-broken', 'any.ts')]);
	const tsdoc = hits.filter((d) => d.code === 'stack(tsdoc-syntax)');
	expect(tsdoc).toHaveLength(1);
	expect(tsdoc[0]?.message).toContain('tsdoc.json');
}, 30_000);

test('base preset sorts imports via the simple-import-sort jsPlugin shim', () => {
	const hits = run('base.jsonc', [join(FIXTURES, 'sort.ts')]);
	const sort = hits.filter((d) => d.code === 'simple-import-sort(imports)');
	expect(sort).toHaveLength(1);
}, 30_000);

test('react preset carries rules-of-hooks', () => {
	const hits = run('react.jsonc', [join(FIXTURES, 'react-hooks.tsx')]);
	const hooks = hits.filter((d) => d.code.includes('rules-of-hooks'));
	expect(hooks).toHaveLength(1);
}, 30_000);

// Task 13 fix-round 1: oxlint enables react/refs + react/set-state-in-effect by default the
// moment the `react` plugin is on — react.jsonc turns both off explicitly (dated comment there).
// Mutation: deleting the two "off" lines from react.jsonc turns this red (both rules fire again).
test('react preset silences react/refs and react/set-state-in-effect (temporary, dated off)', () => {
	const hits = run('react.jsonc', [join(FIXTURES, 'react-new-rules.tsx')]);
	expect(hits.filter((d) => d.code === 'react(refs)')).toHaveLength(0);
	expect(hits.filter((d) => d.code === 'react(set-state-in-effect)')).toHaveLength(0);
}, 30_000);

test('type-aware layer fires under --type-aware and is silent without it', () => {
	const withTa = run('base.jsonc', [join(FIXTURES, 'type-aware.ts')], ['--type-aware']);
	const floating = withTa.filter((d) => d.code === 'typescript(no-floating-promises)');
	expect(floating).toHaveLength(1);

	// Without the flag the rule is silently skipped — documented sharp edge:
	// consumers MUST keep --type-aware in their lint task.
	const withoutTa = run('base.jsonc', [join(FIXTURES, 'type-aware.ts')]);
	expect(withoutTa.filter((d) => d.code === 'typescript(no-floating-promises)')).toHaveLength(0);
}, 30_000);

test('type-aware правила молчат в конфигах инструментов, но не в продовых *.config.ts', () => {
	const floating = (file: string): number =>
		run('base.jsonc', [join(FIXTURES, file)], ['--type-aware']).filter(
			(d) => d.code === 'typescript(no-floating-promises)',
		).length;
	for (const ext of ['ts', 'mts', 'cts']) {
		expect(floating(`vite.config.${ext}`), ext).toBe(0);
	}
	expect(floating(join('src', 'app.config.ts'))).toBe(1);
}, 30_000);

type Preset = {
	extends?: string[];
	plugins?: string[];
	rules?: Record<string, unknown>;
	overrides?: { files: string[]; rules?: Record<string, unknown> }[];
};
// Пресеты — по `exports` пакета: новый `./*.jsonc` попадает под гвард сам.
const PRESETS = Object.keys(
	(
		JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')) as {
			exports: Record<string, string>;
		}
	).exports,
)
	.filter((k) => k.endsWith('.jsonc'))
	.map((k) => k.replace(/^\.\//, '').replace(/\.jsonc$/, ''));
const preset = (name: string): Preset =>
	Bun.JSONC.parse(readFileSync(join(PKG, `${name}.jsonc`), 'utf8')) as Preset;
// Все формы «выключено», что принимает oxlint: "off", "allow", 0 — и массив с ними первым.
const OFF = new Set<unknown>(['off', 'allow', 0]);
const isOff = (v: unknown): boolean => OFF.has(Array.isArray(v) ? v[0] : v);
// Признак type-aware — у самого oxlint, не в комментариях пресета.
function typeAwareRules(): Set<string> {
	const res = spawnSync(OXLINT_BIN, ['--rules', '--format', 'json'], { encoding: 'utf8' });
	// Как в run(): без кода выхода и вывода падение oxlint читается как голый SyntaxError.
	expect(res.status, `status=${res.status} stdout:\n${res.stdout}\nstderr:\n${res.stderr}`).toBe(0);
	const rules = JSON.parse(res.stdout) as { scope: string; value: string; type_aware: boolean }[];
	return new Set(rules.filter((r) => r.type_aware).map((r) => `${r.scope}/${r.value}`));
}

test('каждое type-aware правило, включённое в пресете, выключено в слое disableTypeChecked base — и только оно', () => {
	const ta = typeAwareRules();
	expect(ta.size).toBeGreaterThan(0);
	const layer = preset('base').overrides?.find((o) => o.files.includes('**/*.test.ts'));
	expect(layer).toBeDefined();
	const off = new Set(
		Object.entries(layer?.rules ?? {})
			.filter(([k, v]) => isOff(v) && ta.has(k))
			.map(([k]) => k),
	);
	const on = new Set(
		PRESETS.flatMap((p) =>
			Object.entries(preset(p).rules ?? {})
				.filter(([k, v]) => !isOff(v) && ta.has(k))
				.map(([k]) => k),
		),
	);
	expect(on.size).toBeGreaterThan(0);
	// Включённое без парной строки в override.
	expect([...on].filter((r) => !off.has(r)).sort()).toEqual([]);
	// Мёртвая строка override: правило нигде не включено.
	expect([...off].filter((r) => !on.has(r)).sort()).toEqual([]);
}, 30_000);

test('plugins пресета включают plugins того, от кого он наследует', () => {
	// oxlint сам объединяет plugins по extends; тест держит конвенцию канона: пресет
	// повторяет полный список, чтобы читаться как один файл, а не как дельта родителя.
	// Эффективные plugins родителя: свои, иначе унаследованные по цепочке extends.
	const effective = (name: string): string[] => {
		const p = preset(name);
		if (p.plugins) return p.plugins;
		const parent = p.extends?.[0];
		return parent ? effective(parent.replace(/^\.\//, '').replace(/\.jsonc$/, '')) : [];
	};
	let checked = 0;
	for (const name of PRESETS) {
		const p = preset(name);
		if (!p.plugins || !p.extends?.length) continue;
		for (const parent of p.extends) {
			const parentName = parent.replace(/^\.\//, '').replace(/\.jsonc$/, '');
			const missing = effective(parentName).filter((pl) => !p.plugins?.includes(pl));
			expect(missing, `${name} теряет plugins ${parentName}`).toEqual([]);
			checked += 1;
		}
	}
	// Контроль непустоты: сейчас react ← base и next ← react.
	expect(checked).toBeGreaterThan(0);
});

test('consumer-style extends from another directory resolves presets + jsPlugins', () => {
	const hits = run(join('fixtures', 'consumer', '.oxlintrc.consumer.jsonc'), [
		join(FIXTURES, 'nest-di.ts'),
		join(FIXTURES, 'naming.ts'),
	]);
	// Full nest chain must be live through the cross-directory extends:
	// require-nest-di-decorator (nest) + naming-convention (node).
	expect(hits.filter((d) => d.code === 'stack(require-nest-di-decorator)')).toHaveLength(1);
	expect(hits.filter((d) => d.code === 'stack(naming-convention)').length).toBeGreaterThanOrEqual(
		3,
	);
}, 30_000);

test('oxlint-config не тянет eslint: ни зависимости, ни peer через зависимость', () => {
	const pkg = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')) as {
		dependencies?: Record<string, string>;
	};
	expect(Object.keys(pkg.dependencies ?? {}).filter((n) => n.includes('eslint'))).toEqual([]);
	// Lockfile воркспейса — тот же резолв, что получит потребитель: ключей eslint@ нет.
	const lock = readFileSync(join(PKG, '..', '..', 'pnpm-lock.yaml'), 'utf8');
	expect(lock).not.toMatch(/^ {2}eslint@/m);
});
