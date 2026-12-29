import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

// `proto-version` у setup-toolchain не читает .prototools: пустой вход — последняя версия proto. Версию
// читает шаг action, и он гоняется здесь как есть.
type Step = {
	id?: string;
	uses?: string;
	run?: string;
	shell?: string;
	with?: Record<string, unknown>;
};

const steps = (
	parseYaml(readFileSync(join(ROOT, '.github/actions/setup/action.yml'), 'utf8')) as {
		runs: { steps: Step[] };
	}
).runs.steps;
const protoStep = steps.find((s) => s.id === 'proto');

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Шаг в каталоге с этим .prototools (без аргумента — без файла). */
function run(prototools?: string): { status: number | null; output: string; log: string } {
	const dir = mkdtempSync(join(tmpdir(), 'stack-proto-'));
	dirs.push(dir);
	const repo = join(dir, 'repo');
	mkdirSync(repo);
	if (prototools !== undefined) writeFileSync(join(repo, '.prototools'), prototools);
	const output = join(dir, 'github-output');
	writeFileSync(output, '');
	const r = runStep(protoStep, {
		cwd: repo,
		env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: output },
	});
	return { status: r.status, output: readFileSync(output, 'utf8'), log: r.stdout + r.stderr };
}

describe('setup: версия proto из .prototools', () => {
	test.each([
		['двойные кавычки', 'proto = "0.70.0"\n'],
		['без пробелов', 'proto="0.70.0"\n'],
		['много пробелов и табов', 'proto \t =\t  "0.70.0"  \n'],
		['одинарные кавычки', "proto = '0.70.0'\n"],
		['комментарий после значения', 'proto = "0.70.0" # пин\n'],
		['комментарий вплотную', 'proto = "0.70.0"# пин\n'],
		['CRLF', 'node = "1.0.0"\r\nproto = "0.70.0"\r\n'],
		['без перевода строки в конце', 'node = "1.0.0"\nproto = "0.70.0"'],
		['после других ключей и комментариев', '# пины\nnode = "1.0.0"\n\nproto = "0.70.0"\n[env]\n'],
		['ключ с отступом', '  proto = "0.70.0"\n'],
	])('точная версия уходит в выход: %s', (_, text) => {
		expect(run(text)).toStrictEqual({ status: 0, output: 'version=0.70.0\n', log: '' });
	});

	test('суффикс версии сохраняется', () => {
		expect(run('proto = "1.0.0-rc.1"\n')).toStrictEqual({
			status: 0,
			output: 'version=1.0.0-rc.1\n',
			log: '',
		});
	});

	// proto 0.57.0–0.65.2 качает плагины с ghcr.io/moonrepo, а тот отвечает 403: без кэша `proto install` падает.
	test.each(['0.57.0', '0.64.99', '0.65.0', '0.65.2', '0.65.2-rc.1', '0.058.1'])(
		'версия без живого реестра плагинов заменяется на 0.65.3: %s',
		(version) => {
			expect(run(`proto = "${version}"\n`)).toStrictEqual({
				status: 0,
				output: 'version=0.65.3\n',
				log: `::notice::proto ${version} of .prototools downloads its plugins from ghcr.io/moonrepo, which answers 403: 0.65.3 is installed\n`,
			});
		},
	);

	// 0.56.4 и старше берут плагины из релизов GitHub, 0.65.3 и новее — из ghcr.io/titon.
	test.each([
		'0.0.1',
		'0.9.0',
		'0.56.4',
		'0.56.99',
		'0.65.3',
		'0.65.3-rc.1',
		'0.65.08',
		'0.65.10',
		'0.66.0',
		'0.100.0',
		'1.0.0',
		'1.60.0',
	])('версия с живым реестром плагинов берётся как есть, без сообщения: %s', (version) => {
		expect(run(`proto = "${version}"\n`)).toStrictEqual({
			status: 0,
			output: `version=${version}\n`,
			log: '',
		});
	});

	test.each([
		['файла нет', undefined],
		['строки нет', 'node = "1.0.0"\n'],
		['строка закомментирована', '# proto = "0.1.0"\n'],
		['proto только после заголовка таблицы', '[settings]\nproto = "0.1.0"\n'],
		['заголовок таблицы с отступом', '  [settings]\nproto = "0.1.0"\n'],
		['другой ключ с тем же началом', 'proto-shim = "1.0.0"\n'],
	])('выхода и предупреждения нет: %s', (_, text) => {
		expect(run(text)).toStrictEqual({ status: 0, output: '', log: '' });
	});

	test.each([
		['proto = "0.65"', '0.65'],
		['proto = "latest"', 'latest'],
		['proto = "~0.65"', '~0.65'],
		['proto = "0.65.0.1"', '0.65.0.1'],
		['proto = "v0.65.0"', 'v0.65.0'],
		['proto = "0.65.0-"', '0.65.0-'],
		['proto = 0.65.0', '0.65.0'],
		['proto = "0.65.0" x', '"0.65.0" x'],
		// CRLF: `\r` не часть значения в сообщении.
		['proto = latest\r', 'latest'],
	])('не точная версия — одно предупреждение и пустой выход: %s', (line, value) => {
		expect(run(`${line}\n`)).toStrictEqual({
			status: 0,
			output: '',
			log: `::warning::proto in .prototools is "${value}", not an exact x.y.z version: the one used without this line is taken\n`,
		});
	});

	test('шаг стоит раньше setup-toolchain и отдаёт ему версию', () => {
		const toolchain = steps.findIndex((s) => s.uses?.startsWith('moonrepo/setup-toolchain@'));
		expect(steps.indexOf(protoStep as Step)).toBe(0);
		expect(toolchain).toBeGreaterThan(0);
		expect(steps[toolchain]?.with?.['proto-version']).toBe('${{ steps.proto.outputs.version }}');
	});
});
