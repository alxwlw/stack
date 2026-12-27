import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

// Сторож стороны канона: имена и вход владельца знает только она (решение 5 плана фазы 4 разделения движка).
// Код функции команды и боевых портов получает окружение, cwd и argv параметрами: прочитанное из процесса
// делает тест в процессе зависимым от места запуска (в GitHub Actions GITHUB_ACTIONS=true меняет группы).
// Любое упоминание процесса: окружение, argv и выход, в том числе через Bun.env и деструктуризацию.
const PROCESS_READ = /\bprocess\b|Bun\.(?:env|argv)/;

test.each(['cli.mjs'])('%s не читает процесс: ни окружения, ни cwd, ни argv, ни выхода', (file) => {
	const text = readFileSync(join(import.meta.dir, file), 'utf8');
	expect(text.match(new RegExp(PROCESS_READ, 'g')) ?? []).toStrictEqual([]);
});

// Вход — два оператора: всё остальное, включая чтение процесса, делают start.mjs и main.ts движка.
test('cli.mjs — вход в три строки: shebang node, импорт start и вызов со своим каталогом', () => {
	const lines = readFileSync(join(import.meta.dir, 'cli.mjs'), 'utf8')
		.split('\n')
		.filter((l) => l.trim() !== '');
	expect(lines).toStrictEqual([
		'#!/usr/bin/env node',
		"import { start } from '@alxwlw/stack-engine/start';",
		"await start(new URL('..', import.meta.url));",
	]);
	expect(lines).toHaveLength(3);
});

// Строка 5 приёмки: сквозных запусков cli.mjs мало и они в двух файлах; остальное идёт в процессе. Тесты движка
// запускают процесс входом acme (его считает сторож в source-guards.test.ts), здесь — запуски входа владельца.
test('сквозных запусков cli.mjs — не больше пятнадцати, в двух файлах', () => {
	const launches: Record<string, number> = {};
	const aliased: string[] = [];
	for (const f of new Bun.Glob('*.test.ts').scanSync(import.meta.dir)) {
		if (f === 'owner-guards.test.ts') continue;
		const text = readFileSync(join(import.meta.dir, f), 'utf8');
		// Псевдоним при импорте прячет запуск от счёта: красный тест называет файл-нарушитель.
		if (/\brunCli\s+as\b|\bCLI\s+as\b/.test(text)) aliased.push(f);
		// Список импорта — не запуск. Запуск — вызов runCli или константа CLI среди аргументов.
		const body = text.replace(/^import[\s\S]*?;\n/gm, '');
		const n = body.match(/\brunCli\(|[,[(]\s*CLI\s*[,\])]/g)?.length ?? 0;
		if (n > 0) launches[f] = n;
	}
	expect(aliased).toStrictEqual([]);
	expect(Object.keys(launches).toSorted()).toStrictEqual([
		'owner-cli-guardrails-gitleaks.test.ts',
		'owner-cli.test.ts',
	]);
	expect(Object.values(launches).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(15);
});

// Тесты и помощники канона зовут repo-rules через inProcessRepoRules; то же для движка и tests/ держит
// repo-rules-port.test.ts. Динамический импорт читает экспорты пакета и сюда не входит.
test('тесты не импортируют main repo-rules: он зовётся через inProcessRepoRules', () => {
	const files = [...new Bun.Glob('*.ts').scanSync(import.meta.dir)].toSorted();
	expect(files).toContain('testkit-owner.ts');
	const direct = files.filter((f) =>
		new Bun.Transpiler({ loader: 'ts' })
			.scanImports(readFileSync(join(import.meta.dir, f), 'utf8'))
			.some((i) => i.kind === 'import-statement' && i.path === '@alxwlw/repo-rules'),
	);
	expect(direct).toStrictEqual([]);
});

test('раскладка: в пакете канона — вход и тесты канона, в пакете движка — ни одного из них', () => {
	const canon = readdirSync(import.meta.dir).toSorted();
	expect(canon).toContain('cli.mjs');
	expect(
		canon.filter(
			(f) =>
				f !== 'cli.mjs' &&
				!/^owner-.+\.test\.ts$/.test(f) &&
				!/^testkit-owner(?:-acceptance)?\.ts$/.test(f),
		),
	).toStrictEqual([]);
});
