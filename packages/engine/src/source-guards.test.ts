import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { ROOT } from './testkit.ts';

// The code of the command function and of the live ports takes the environment, cwd and argv as parameters: what is
// read from the process makes an in-process test depend on where it runs (in GitHub Actions GITHUB_ACTIONS=true changes groups).
// The entries outside the list do read the process, by right: main.ts (the command under bun) and start.mjs (starts bun from node).
const NO_PROCESS = [
	'command.ts',
	'output.ts',
	'peers-port.ts',
	'repo-rules-port.ts',
	'sync-pr-port.ts',
	'guardrails-port.ts',
	'canon-package.ts',
	'args.ts',
	'author.ts',
	'create.ts',
	'release.ts',
	'rollout.ts',
	'schema-file.ts',
];

// Any mention of the process: environment, argv and exit, including through Bun.env and destructuring.
const PROCESS_READ = /\bprocess\b|Bun\.(?:env|argv)/;

test.each(NO_PROCESS)('%s does not read the process: no environment, cwd, argv or exit', (file) => {
	const text = readFileSync(join(import.meta.dir, file), 'utf8');
	expect(text.match(new RegExp(PROCESS_READ, 'g')) ?? []).toStrictEqual([]);
});

test.each([
	'const t = Bun.env.GH_TOKEN;',
	'const { env, argv } = process;',
	'const a = process.argv[2];',
	'const e = process.env;',
	'process.exit(1);',
	'const d = process.cwd();',
	'const v = Bun.argv;',
])('the guard regex catches a violation: %s', (line) => {
	expect(PROCESS_READ.test(line)).toBe(true);
});

// The print port of the entry writes through console: a stream write cuts the output on an immediate exit (128 KiB).
test('main.ts after the pass-through prints only through console.log and console.error', () => {
	const text = readFileSync(join(import.meta.dir, 'main.ts'), 'utf8');
	const entry = text.slice(text.indexOf('const print'));
	expect(entry).toContain('console.log(');
	expect(entry).toContain('console.error(');
	expect(entry.match(STREAM_WRITE) ?? []).toStrictEqual([]);
});

// The guard is wider than a single `.write(`: writeSync, Bun.stdout.writer() and any mention of stdout/stderr.
const STREAM_WRITE = /\.write\w*\(|\bstd(?:out|err)\b/g;
test.each(['fs.writeSync(1, s)', 'Bun.stdout.writer()', 'process.stdout.write(s)'])(
	'the entry print regex catches a stream write: %s',
	(line) => {
		expect(line.match(STREAM_WRITE)).not.toBeNull();
	},
);

// Launching the acme entry as a process is expensive: the launches live in three files and are few. A launch is a runAcme
// call or the ACME_ENTRY constant among the arguments (a test that needs pipes and a shell calls the entry itself).
test('launches of the acme entry: at most twenty-one in acme and cli .test.ts, two in start.test.ts', () => {
	const launches: Record<string, number> = {};
	const aliased: string[] = [];
	for (const f of new Bun.Glob('*.test.ts').scanSync(import.meta.dir)) {
		if (f === 'source-guards.test.ts') continue;
		const text = readFileSync(join(import.meta.dir, f), 'utf8');
		// An import alias hides a launch from the count: the red test names the offending file.
		if (/\brunAcme\s+as\b|\bACME_ENTRY\s+as\b/.test(text)) aliased.push(f);
		// An import list is not a launch.
		const body = text.replace(/^import[\s\S]*?;\n/gm, '');
		const n = body.match(/\brunAcme\(|[,[(]\s*ACME_ENTRY\s*[,\])]/g)?.length ?? 0;
		if (n > 0) launches[f] = n;
	}
	expect(aliased).toStrictEqual([]);
	expect(Object.keys(launches).toSorted()).toStrictEqual([
		'acme.test.ts',
		'cli.test.ts',
		'start.test.ts',
	]);
	// The two launches of start.test.ts, the entry through a link and what its output is compared with, are counted apart.
	expect(launches['start.test.ts']).toBe(2);
	const others = (launches['acme.test.ts'] ?? 0) + (launches['cli.test.ts'] ?? 0);
	expect(others).toBeLessThanOrEqual(21);
});

// Engine sources: not tests and not test helpers.
const ENGINE_SOURCES = readdirSync(import.meta.dir).filter(
	(f) => /\.(?:ts|mjs)$/.test(f) && !f.endsWith('.test.ts') && !f.startsWith('testkit'),
);

test('the source guards see .mjs files too', () => {
	expect(ENGINE_SOURCES).toContain('start.mjs');
});

// Only the entry knows its own place on disk: the engine gets the canon directory as a parameter.
const OWN_PLACE =
	/import\.meta\.(?:url|dirname|dir|filename|path)\b|\b__dirname\b|\b__filename\b|\bcanonDir\b/;
// Engine files next to it (not the canon): their place on disk is the source of the engine itself.
const OWN_FILE_FRAGMENTS: Record<string, string[]> = {
	// The package.json of the engine itself: --version prints its version.
	'main.ts': ["new URL('../package.json', import.meta.url)"],
	// The same for the author command.
	'author-main.ts': ["new URL('../package.json', import.meta.url)"],
	// The canon repository template: files of the engine package.
	'create.ts': ["new URL('../template/', import.meta.url)"],
	'guardrails-markdownlint.ts': [
		"new URL('./markdownlint-run.ts', import.meta.url)",
		"new URL('./markdownlint-run.bunfig.toml', import.meta.url)",
	],
};
const readWithoutOwnFiles = (file: string): string => {
	let text = readFileSync(join(import.meta.dir, file), 'utf8');
	for (const frag of OWN_FILE_FRAGMENTS[file] ?? []) {
		if (!text.includes(frag)) throw new Error(`${file}: missing fragment ${frag}`);
		text = text.replace(frag, '');
	}
	return text;
};

test.each(ENGINE_SOURCES)('%s does not know its place on disk', (file) => {
	expect(readWithoutOwnFiles(file).match(new RegExp(OWN_PLACE, 'g')) ?? []).toStrictEqual([]);
});

test.each([
	"join(dirname(fileURLToPath(import.meta.url)), '..', 'canon')",
	'import.meta.dir',
	`${['canon', 'Dir'].join('')}()`,
	'__dirname',
])('the own-place guard catches: %s', (sample) => {
	expect(OWN_PLACE.test(sample)).toBe(true);
});

test.each(["import.meta.resolve('markdownlint-cli2')", 'import.meta.main', 'OWNER_CANON.dir'])(
	'the own-place guard does not catch: %s',
	(sample) => {
		expect(OWN_PLACE.test(sample)).toBe(false);
	},
);

// The modules of the Guardrails group take the temporary directory root from the run environment (tmpRoot). The process
// is closed to them entirely: any word process (except process.execPath), Bun.env, a tmpdir call, os.tmpdir and an import of
// node:os or node:process (an alias or destructuring does not help).
const GROUP_MODULES = ENGINE_SOURCES.filter((f) => f.startsWith('guardrails'));
const GROUP_PROCESS_STATE =
	/\bprocess\b(?!\.execPath\b)|\bBun\.env\b|\btmpdir\s*\(|\bos\.tmpdir\b|\bfrom\s+['"](?:node:)?(?:os|process)['"]/;

test.each(GROUP_MODULES)(
	'%s does not read the process or os: no process, Bun.env or tmpdir',
	(file) => {
		expect(
			readWithoutOwnFiles(file).match(new RegExp(GROUP_PROCESS_STATE, 'g')) ?? [],
		).toStrictEqual([]);
	},
);

test('the group guard sees the modules of the group', () => {
	expect(GROUP_MODULES).toContain('guardrails-walk.ts');
	expect(GROUP_MODULES).toContain('guardrails-tmp.ts');
});

test.each([
	"mkdtempSync(join(tmpdir(), 'x'))",
	'os.tmpdir()',
	'tmpdir ()',
	'Bun.env.TMPDIR',
	'const { env: e } = process;',
	"import { tmpdir as td } from 'node:os'; td()",
	"import { env } from 'node:process'; env.TMPDIR",
	"process['env'].TMPDIR",
	'const p = process; p.env.TMPDIR',
	'const f = os.tmpdir; f()',
	`${['process', 'env'].join('.')}.TMPDIR = d`,
])('the group guard catches: %s', (sample) => {
	expect(GROUP_PROCESS_STATE.test(sample)).toBe(true);
});

test.each(['tmpRoot(env)', 'cmd: process.execPath,', 'const t = tmpRoot(env);'])(
	'the group guard does not catch: %s',
	(sample) => {
		expect(GROUP_PROCESS_STATE.test(sample)).toBe(false);
	},
);

// The walk and the rule know no tool names: they read the entries of a list. The only name in these
// files is the prefix of the temporary directory of the copy.
const WALK_FILES = [
	'guardrails-walk.ts',
	'guardrails-tool.ts',
	'guardrails-bin.ts',
	'guardrails-tmp.ts',
	'guardrails-rule.ts',
];
const TOOL_NAME = /actionlint|shellcheck|gitleaks|hadolint|markdownlint|yamllint|\buv\b/i;
const withoutCopyPrefix = (text: string): string => text.replaceAll('stack-gitleaks-', '');

test.each(WALK_FILES)('the walk and the rule know no tool names: %s', (file) => {
	const text = readFileSync(join(ROOT, 'packages', 'engine', 'src', file), 'utf8');
	expect(withoutCopyPrefix(text).match(new RegExp(TOOL_NAME, 'gi')) ?? []).toStrictEqual([]);
});

test.each(['// spawn hadolint', "proto: 'uv'"])('the tool name guard catches: %s', (sample) => {
	expect(TOOL_NAME.test(withoutCopyPrefix(sample))).toBe(true);
});

test.each(["mkdtempSync(join(root, 'stack-gitleaks-'))", 'guardrails'])(
	'the tool name guard does not catch: %s',
	(sample) => {
		expect(TOOL_NAME.test(withoutCopyPrefix(sample))).toBe(false);
	},
);

// The fake port of the group is only `fakeGuardrailRunner` of testkit. The guard looks for two signs of a local port:
// the name of the former helper and the table key `[cmd, ...argv].join(' ')`; a journal entry key is `keyOf` / `rowKey`
// of testkit-walk. It does not see other ways to build a key (template, concatenation).
const FAKE_PORT =
	/\bfake[P]ort\b|\[\s*[\w.]+\s*,\s*\.\.\.\s*[\w.]+\s*\]\s*\.join\(\s*['"] ['"]\s*\)/;
const ENGINE_SRC = join(ROOT, 'packages', 'engine', 'src');
const GUARDRAIL_TESTS = readdirSync(ENGINE_SRC).filter(
	(f) => f.startsWith('guardrails') && f.endsWith('.test.ts'),
);

test.each(GUARDRAIL_TESTS)('the fake port of the group is only in testkit: %s', (file) => {
	expect(FAKE_PORT.test(readFileSync(join(ENGINE_SRC, file), 'utf8'))).toBe(false);
});

test('the file list of the fake port guard', () => {
	expect(GUARDRAIL_TESTS).toContain('guardrails-walk.test.ts');
	expect(GUARDRAIL_TESTS).toContain('guardrails-hadolint-run.test.ts');
	expect(GUARDRAIL_TESTS.filter((f) => f.startsWith('testkit'))).toStrictEqual([]);
});

test.each([
	`function ${'fake'}Port(table) {`,
	"table[[cmd, ...argv].join(' ')]",
	"[c.cmd, ...c.argv].join(' ')",
])('the fake port guard catches: %s', (sample) => {
	expect(FAKE_PORT.test(sample)).toBe(true);
});

test.each(['rowKey(cmd, argv)', 'keyOf(c)', "['a', 'b'].join(' ')"])(
	'the fake port guard does not catch: %s',
	(sample) => {
		expect(FAKE_PORT.test(sample)).toBe(false);
	},
);

// The branch and hook names come from the canon command (names.ts): no literals of the owner are left in the sources.
const OWNER_NAMES = /stack\/v|stack:post-sync/;

test.each(ENGINE_SOURCES)('%s does not spell the branch and hook names as literals', (file) => {
	expect(readWithoutOwnFiles(file).match(new RegExp(OWNER_NAMES, 'g')) ?? []).toStrictEqual([]);
});

test.each(['const b = `stack/v${version}`;', "scripts?.['stack:post-sync']"])(
	'the branch and hook name guard catches: %s',
	(sample) => {
		expect(OWNER_NAMES.test(sample)).toBe(true);
	},
);

// The pin rule reads sites and images from the canon parameters and knows no tool names: they live
// in canon parameters (in tests, in a fake canon), not in the engine sources.
const PIN_RULE_FILES = [
	'toolchain-pins.ts',
	'toolchain-pins-rule.ts',
	'action-input-pins.ts',
	'action-input-pins-rule.ts',
];
const PIN_TOOL_NAME = /moon|\buv\b|playwright|astral|mcr\.microsoft|foundry/i;

test.each(PIN_RULE_FILES)('the pin rule knows no names of the new tools: %s', (file) => {
	const text = readFileSync(join(ENGINE_SRC, file), 'utf8');
	expect(text.match(new RegExp(PIN_TOOL_NAME, 'gi')) ?? []).toStrictEqual([]);
});

test.each(['// moonrepo', "tool: 'uv'", 'foundry-rs/foundry-toolchain'])(
	'the pin name guard catches: %s',
	(sample) => {
		expect(PIN_TOOL_NAME.test(sample)).toBe(true);
	},
);

test.each(['tool: site.tool', 'values'])('the pin name guard does not catch: %s', (sample) => {
	expect(PIN_TOOL_NAME.test(sample)).toBe(false);
});
