/**
 * Модуль пакета: пресеты и слои объектами. Всё проверяется настоящим oxlint (и tsc) против тех же
 * `.jsonc`, из которых модуль читает правила.
 */
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';
import { parse } from 'jsonc-parser';

import * as entry from './index.mjs';
import pkg from './package.json';

const PKG = import.meta.dir;
const FIXTURES = join(PKG, 'fixtures');
const CONSUMER = join(FIXTURES, 'ts-consumer');
const OXLINT = join(PKG, 'node_modules', 'oxlint', 'bin', 'oxlint');
const TSC = join(PKG, '..', '..', 'node_modules', '.bin', 'tsc');
const LAYERS = join(CONSUMER, 'layers.config.ts');
const TSCONFIG_NODE = join(PKG, '..', 'tsconfig', 'node.json');

const PRESETS = Object.keys(pkg.exports)
	.filter((key) => key.endsWith('.jsonc'))
	.map((key) => key.slice('./'.length, -'.jsonc'.length));

const temps: string[] = [];
afterAll(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
	const dir = mkdtempSync(join(tmpdir(), 'oxlint-entry-'));
	temps.push(dir);
	return dir;
}

async function exec(cmd: string[], cwd = PKG): Promise<{ code: number; out: string; err: string }> {
	const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, out: stdout + stderr, err: stderr };
}

/** Коды находок по каждому файлу; код выхода выше 1 — конфиг не загрузился. */
async function lint(config: string, files: string[], args: string[] = []): Promise<string[][]> {
	const res = await exec([
		process.execPath,
		OXLINT,
		'--config',
		config,
		'--format',
		'json',
		...args,
		...files,
	]);
	expect(res.code, res.out).toBeLessThanOrEqual(1);
	const { diagnostics } = JSON.parse(res.out) as {
		diagnostics: { code: string; filename: string }[];
	};
	return files.map((file) =>
		diagnostics.filter((d) => file.endsWith(d.filename)).map((d) => d.code),
	);
}

async function printConfig(config: string, file: string): Promise<unknown> {
	const res = await exec([process.execPath, OXLINT, '--print-config', '--config', config, file]);
	expect(res.code, res.out).toBe(0);
	const printed = JSON.parse(res.out, (key, value: unknown) =>
		key === '$schema' || key === 'specifier' ? undefined : value,
	) as { jsPlugins?: { name: string }[] };
	printed.jsPlugins?.sort((a, b) => a.name.localeCompare(b.name));
	return printed;
}

const readJsonc = (name: string) =>
	parse(readFileSync(join(PKG, `${name}.jsonc`), 'utf8')) as {
		plugins: string[];
		rules: Record<string, unknown>;
		overrides: { files: string[]; rules: Record<string, unknown> }[];
	};

test('у каждого пресета из exports есть объект, лишних экспортов нет', () => {
	expect(Object.keys(entry).sort()).toEqual([...PRESETS, 'reactLayer', 'outOfProgramLayer'].sort());
});

test('пресет без extends в файле не получает его в объекте', () => {
	expect(entry.base).not.toHaveProperty('extends');
	expect(entry.library).not.toHaveProperty('extends');
});

test.concurrent.each(PRESETS)('пресет %s объектом разбирается так же, как файлом', async (name) => {
	const dir = temp();
	// library — оверлей: сам по себе не работает, проверяется поверх node.
	const names = name === 'library' ? ['node', 'library'] : [name];
	const object = join(dir, 'object.config.ts');
	const file = join(dir, 'file.jsonc');
	const body = names.length > 1 ? `{ extends: [${names.join(', ')}] }` : name;
	writeFileSync(
		object,
		`import { ${names.join(', ')} } from ${JSON.stringify(join(PKG, 'index.mjs'))};\nexport default ${body};\n`,
	);
	writeFileSync(file, JSON.stringify({ extends: names.map((n) => join(PKG, `${n}.jsonc`)) }));
	const single = names.length > 1 ? file : join(PKG, `${name}.jsonc`);
	const target = join(FIXTURES, 'sort.ts');
	const [actual, expected] = await Promise.all([
		printConfig(object, target),
		printConfig(single, target),
	]);
	expect(actual).toEqual(expected);
});

test('слой react — всё, что react.jsonc добавляет к base', () => {
	expect(entry.reactLayer.rules).toStrictEqual(readJsonc('react').rules as never);
	expect(entry.reactLayer.plugins).toStrictEqual(['react', 'jsx-a11y']);
	expect(entry.reactLayer.env).toStrictEqual({ browser: true });
});

test('слой outOfProgram — override base.jsonc целиком', () => {
	const override = readJsonc('base').overrides.find((o) => o.files.includes('**/*.test.ts'));
	expect(entry.outOfProgramLayer).toStrictEqual(override as never);
});

test('правка слоя на месте не меняет пресет', async () => {
	const script = `
		const m = await import(${JSON.stringify(join(PKG, 'index.mjs'))});
		m.reactLayer.rules['react/refs'] = 'error';
		m.outOfProgramLayer.files.push('added/**');
		console.log(JSON.stringify({ refs: m.react.rules['react/refs'], overrides: m.base.overrides }));
	`;
	const res = await exec([process.execPath, '-e', script]);
	expect(res.code, res.out).toBe(0);
	expect(JSON.parse(res.out)).toEqual({ refs: 'off', overrides: readJsonc('base').overrides });
});

test('без override для файлов вне программ модуль не загружается', async () => {
	const dir = temp();
	for (const name of ['index.mjs', ...PRESETS.map((n) => `${n}.jsonc`)]) {
		const text = readFileSync(join(PKG, name), 'utf8');
		writeFileSync(join(dir, name), text.replace('"**/*.test.ts",', ''));
	}
	mkdirSync(join(dir, 'node_modules'));
	symlinkSync(join(PKG, 'node_modules', 'jsonc-parser'), join(dir, 'node_modules', 'jsonc-parser'));
	// Только сообщение: трассировка bun цитирует исходник вместе с текстом самой ошибки.
	const script = `await import('./index.mjs').catch((e) => process.stdout.write(e.message));`;
	const res = await exec([process.execPath, '-e', script], dir);
	expect(res.out).toBe('@alxwlw/oxlint-config: base.jsonc has no override with **/*.test.ts');
});

test.concurrent('слой react действует только в своих путях', async () => {
	const [hooks = [], outside = []] = await lint(LAYERS, [
		join(FIXTURES, 'react-hooks.tsx'),
		join(FIXTURES, 'react-new-rules.tsx'),
	]);
	expect(hooks).toContain('react-hooks(rules-of-hooks)');
	// Во втором файле есть находки node — значит, он проверен.
	expect(outside).toContain('stack(naming-convention)');
	expect(outside.filter((code) => /^(react|react-hooks|jsx-a11y)\(/.test(code))).toEqual([]);
});

test.concurrent('слой outOfProgram выключает type-aware правила в добавленных путях', async () => {
	const file = join(FIXTURES, 'type-aware.ts');
	const [[plain], [layered]] = await Promise.all([
		lint(join(PKG, 'node.jsonc'), [file], ['--type-aware']),
		lint(LAYERS, [file], ['--type-aware']),
	]);
	expect(plain).toContain('typescript(no-floating-promises)');
	expect(layered).not.toContain('typescript(no-floating-promises)');
});

let packed: Promise<string> | undefined;
/** Распакованный архив пакета; зависимости лежат рядом, как в хранилище pnpm. */
function unpack(): Promise<string> {
	packed ??= (async () => {
		const store = temp();
		const dir = join(store, 'oxlint-config');
		mkdirSync(dir);
		const pack = await exec(['npm', 'pack', '--ignore-scripts', '--pack-destination', dir]);
		expect(pack.code, pack.out).toBe(0);
		const tar = await exec(['tar', '-xzf', `alxwlw-oxlint-config-${pkg.version}.tgz`], dir);
		expect(tar.code, tar.out).toBe(0);
		mkdirSync(join(store, 'node_modules'));
		// Только объявленные зависимости и пир oxlint (его типы импортирует index.d.ts):
		// забытая в package.json делает тест красным.
		for (const dep of [...Object.keys(pkg.dependencies), 'oxlint']) {
			const link = join(store, 'node_modules', dep);
			mkdirSync(dirname(link), { recursive: true });
			symlinkSync(join(PKG, 'node_modules', dep), link);
		}
		return join(dir, 'package');
	})();
	return packed;
}

/** Приложение потребителя: пакет из архива стоит в `node_modules` символической ссылкой. */
async function consumerApp(): Promise<{ app: string; unpacked: string }> {
	const unpacked = await unpack();
	const app = temp();
	mkdirSync(join(app, 'node_modules', '@alxwlw'), { recursive: true });
	symlinkSync(unpacked, join(app, 'node_modules', '@alxwlw', 'oxlint-config'));
	return { app, unpacked };
}

test.concurrent.each([
	['node', 'node'],
	['bun', process.execPath],
])(
	'пакет из архива грузится под %s',
	async (_name, runtime) => {
		const { app, unpacked } = await consumerApp();
		writeFileSync(
			join(app, 'names.mjs'),
			`import * as all from '@alxwlw/oxlint-config';
import { nest, reactLayer } from '@alxwlw/oxlint-config';
const paths = (c) => [...(c.jsPlugins ?? []).map((p) => p.specifier), ...(c.extends ?? []).flatMap(paths)];
console.log(JSON.stringify({ names: Object.keys(all), paths: paths(nest), layer: reactLayer.plugins }));
`,
		);
		writeFileSync(
			join(app, 'oxlint.config.ts'),
			`import { nest, reactLayer } from '@alxwlw/oxlint-config';
export default { extends: [nest], overrides: [{ ...reactLayer, files: ['**/*.tsx'] }] };
`,
		);
		const loaded = await exec([runtime, 'names.mjs'], app);
		expect(loaded.code, loaded.out).toBe(0);
		const { names, paths } = JSON.parse(loaded.out) as { names: string[]; paths: string[] };
		expect(names).toHaveLength(8);
		expect(paths).toHaveLength(2);
		for (const path of paths) {
			expect(path).toStartWith(realpathSync(unpacked));
			expect(existsSync(path), path).toBe(true);
		}
		const res = await exec(
			[runtime, OXLINT, '--config', 'oxlint.config.ts', join(FIXTURES, 'sort.ts')],
			app,
		);
		expect(res.code, res.out).toBe(1);
		expect(res.out).toContain('simple-import-sort(imports)');
	},
	30_000,
);

/** Блок `ts` из раздела `Rule layers` README пакета. */
function readmeExample(): string {
	const readme = readFileSync(join(PKG, 'README.md'), 'utf8');
	return /^### Rule layers$[\s\S]*?^```ts$\n([\s\S]*?)^```$/m.exec(readme)?.[1] ?? '';
}

test.concurrent.each([
	['без "type"', '{}'],
	['с "type": "commonjs"', '{ "type": "commonjs" }'],
])(
	'пример из README под названным им именем грузится под node в пакете %s',
	async (_name, manifest) => {
		const { app } = await consumerApp();
		symlinkSync(join(PKG, 'node_modules', 'oxlint'), join(app, 'node_modules', 'oxlint'));
		const example = readmeExample();
		// Имя файла — из первой строки самого примера: README называет то, что потребитель и создаст.
		const name = /^\/\/ (\S+)\n/.exec(example)?.[1] ?? '';
		expect(name).toStartWith('oxlint.config.');
		writeFileSync(join(app, 'package.json'), manifest);
		writeFileSync(join(app, name), example);
		writeFileSync(join(app, 'sort.ts'), readFileSync(join(FIXTURES, 'sort.ts'), 'utf8'));
		const res = await exec(['node', 'node_modules/oxlint/bin/oxlint', '.'], app);
		expect(res.code, res.out).toBe(1);
		expect(res.out).toContain('simple-import-sort(imports)');
		expect(res.err).not.toContain('Warning');
	},
	30_000,
);

/**
 * Проверка типов одного файла потребителя в каталоге `dir`. `declaration` не трогается: пресет
 * `@alxwlw/tsconfig` его включает, и конфиг потребителя должен проходить вместе с ним.
 */
function typecheck(dir: string, file: string, source: string, base = TSCONFIG_NODE) {
	writeFileSync(join(dir, 'package.json'), '{ "type": "module" }');
	writeFileSync(join(dir, file), source);
	writeFileSync(
		join(dir, 'tsconfig.json'),
		JSON.stringify({
			extends: base,
			compilerOptions: { noEmit: true, types: [] },
			include: [file],
		}),
	);
	return exec([TSC, '-p', dir]);
}

/** Каталог, где пакет и oxlint резолвятся из репозитория. */
function linkedDir(): string {
	const dir = temp();
	mkdirSync(join(dir, 'node_modules', '@alxwlw'), { recursive: true });
	symlinkSync(PKG, join(dir, 'node_modules', '@alxwlw', 'oxlint-config'));
	symlinkSync(join(PKG, 'node_modules', 'oxlint'), join(dir, 'node_modules', 'oxlint'));
	return dir;
}

test.concurrent('типы модуля сходятся с типами oxlint', async () => {
	const broken = readFileSync(LAYERS, 'utf8').replace('extends: [node]', "extends: ['node']");
	const [good, bad] = await Promise.all([
		exec([TSC, '-p', CONSUMER]),
		typecheck(linkedDir(), 'layers.config.ts', broken, join(CONSUMER, 'tsconfig.json')),
	]);
	expect(good.code, good.out).toBe(0);
	expect(bad.code, bad.out).not.toBe(0);
	expect(bad.out).toContain("Type 'string' has no properties in common with type 'OxlintConfig'");
}, 30_000);

test.concurrent('пример из README проходит проверку типов с пресетом tsconfig', async () => {
	const example = readmeExample();
	expect(example).toContain('export default');
	const res = await typecheck(linkedDir(), 'oxlint.config.ts', example);
	expect(res.code, res.out).toBe(0);
}, 30_000);

test.concurrent('архив отдаёт потребителю типы всех восьми имён', async () => {
	const { app } = await consumerApp();
	// Сам потребитель ставит oxlint: его типы нужны и файлу, и index.d.ts.
	symlinkSync(join(PKG, 'node_modules', 'oxlint'), join(app, 'node_modules', 'oxlint'));
	const res = await typecheck(
		app,
		'types.ts',
		`import { base, library, nest, next, node, outOfProgramLayer, react, reactLayer } from '@alxwlw/oxlint-config';
import type { OxlintConfig } from 'oxlint';

export const presets: OxlintConfig[] = [base, node, nest, react, next, library];
export const layers: object[] = [reactLayer, outOfProgramLayer];
`,
	);
	expect(res.code, res.out).toBe(0);
}, 30_000);
