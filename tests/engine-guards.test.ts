import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

// Engine guards: only the canon side knows the owner's names and entry. The canon package directory name in the samples is
// assembled from parts: this file itself does not name the canon (layout.test.ts).
const ENGINE_DIR = join(import.meta.dir, '..', 'packages', 'engine', 'src');
const STACK = 'st' + 'ack';
// Profiles of the owner's canon: the engine must not have them, and the guards need to know what to look for. The canon lives
// in another repository, and nothing checks that this list equals its profiles.
const PROFILES: readonly string[] = ['node', 'contracts', 'infra'];

// The names of the owner's canon live in its settings, not in the engine sources.
const ENGINE_SOURCES = readdirSync(ENGINE_DIR).filter(
	(f) => /\.(?:ts|mts|mjs)$/.test(f) && !f.endsWith('.test.ts') && !f.startsWith('testkit'),
);
// The names of the removed constants are assembled from parts: as whole words in a test they would be removed-code residue for cite-check.
const REMOVED = [
	['PROF', 'ILES'],
	['STACK_CONFIG_', 'FILE'],
	['SCO', 'PE'],
	['DEPRECATED_', 'GROUPS'],
	['STACK_RENOVATE_', 'PRESET'],
	['SEED_', 'CHECKS'],
	['PEERS_', 'BASELINE'],
].map((p) => p.join(''));
const OWNER_NAMES = new RegExp(
	String.raw`\.stack\.jsonc|node\|contracts\|infra|@alxwlw/(?:canon|stack)|\b(?:${REMOVED.join('|')})\b`,
	'g',
);

// The names made of parts are pinned in reversed spelling: a typo in a part, even of the same length, turns the test red.
test('the names of the removed constants are assembled without typos', () => {
	expect(REMOVED.map((s) => [...s].toReversed().join(''))).toStrictEqual([
		'SELIFORP',
		'ELIF_GIFNOC_KCATS',
		'EPOCS',
		'SPUORG_DETACERPED',
		'TESERP_ETAVONER_KCATS',
		'SKCEHC_DEES',
		'ENILESAB_SREEP',
	]);
});

test('word boundary: a removed name inside a longer identifier is not caught', () => {
	expect(`${REMOVED[2]}D`.match(OWNER_NAMES)).toBeNull();
	expect(`D${REMOVED[2]}`.match(OWNER_NAMES)).toBeNull();
});

test('the name guard sees the sources', () => {
	expect(ENGINE_SOURCES.length).toBeGreaterThanOrEqual(50);
	expect(ENGINE_SOURCES).toContain('canon-settings.ts');
	expect(ENGINE_SOURCES).toContain('start.mjs');
	expect(ENGINE_SOURCES).toContain('start-exports.d.mts');
	expect(ENGINE_SOURCES).not.toContain('testkit-sources.ts');
});

test.each(ENGINE_SOURCES)('%s does not mention the names of the canon of the owner', (file) => {
	expect(readFileSync(join(ENGINE_DIR, file), 'utf8').match(OWNER_NAMES) ?? []).toStrictEqual([]);
});

test.each([
	"'.stack.jsonc'",
	"'--profile is required: <node|contracts|infra>'",
	"'./node_modules/@alxwlw/stack/schema.json'",
	"'./node_modules/@alxwlw/canon/schema.json'",
	`${REMOVED[0]}.join`,
	`join(repoRoot, ${REMOVED[1]})`,
	`name.startsWith(${REMOVED[2]})`,
])('the regex for the names of the canon of the owner catches: %s', (sample) => {
	expect(sample.match(OWNER_NAMES)).not.toBeNull();
});

// The owner's name in the source text: outside the import specifiers of the repo-rules package it names the canon.
const OWNER_SCOPE = 'alx' + 'wlw';
const REPO_RULES_IMPORT = new RegExp(
	String.raw`from '@${OWNER_SCOPE}/repo-rules'|import\('@${OWNER_SCOPE}/repo-rules'\)`,
	'g',
);
const withoutImports = (text: string): string => text.replace(REPO_RULES_IMPORT, '');

test.each(ENGINE_SOURCES)('%s does not name the owner outside the repo-rules import', (file) => {
	const text = withoutImports(readFileSync(join(ENGINE_DIR, file), 'utf8'));
	expect(text.split('\n').filter((l) => l.includes(OWNER_SCOPE))).toStrictEqual([]);
});

test.each([
	"'github>alxwlw/stack//renovate/canon.json5#v1'",
	'// package @alxwlw/repo-rules',
	"import x from '@alxwlw/tsconfig';",
])('the owner guard catches: %s', (sample) => {
	expect(withoutImports(sample).includes(OWNER_SCOPE)).toBe(true);
});

test.each([
	"import { runRepoRules } from '@alxwlw/repo-rules';",
	"await import('@alxwlw/repo-rules')",
])('the owner guard does not catch a repo-rules import: %s', (sample) => {
	expect(withoutImports(sample).includes(OWNER_SCOPE)).toBe(false);
});

// Profiles of the owner: a profile name in engine code is a string literal or `--profile <name>`.
// `node` is also a toolchain pin, so the bare word is caught only for names with no tool of the same name.
const TOOL_HOMONYMS = ['node'];
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const profileHits = (text: string, name: string): string[] => {
	const q = escape(name);
	const parts = [String.raw`(['"\`])${q}\1`, String.raw`--profile ${q}`];
	if (!TOOL_HOMONYMS.includes(name)) parts.push(String.raw`(?<![\w.])${q}(?![\w:])`);
	return text.match(new RegExp(parts.join('|'), 'g')) ?? [];
};
// Three places of toolchain-pins.ts where `node` is a tool, not a profile.
const PINS_TOOL_FRAGMENTS = [
	"'node' | 'bun'",
	"'node-version': 'node'",
	"image[1] === 'node' ? 'node' : 'bun'",
];
// Places where `node` is a tool, not a profile: the RULE_PINS table, two pin reads and the name of the proto shim.
const TOOL_FRAGMENTS: Record<string, string[]> = {
	'start.mjs': ["env['PROTO_SHIM_NAME'] !== 'node'"],
	'toolchain-pins.ts': PINS_TOOL_FRAGMENTS,
	'rule-settings.ts': ["['node']"],
	'deps.ts': ["pinOf(canon.pins, 'node')", "pinOf(canon.pins, 'node')"],
	// The npm CLI is run with the node binary on publish.
	'release.ts': ["spawnSync('node'"],
};
const readForProfiles = (file: string): string => {
	let text = readFileSync(join(ENGINE_DIR, file), 'utf8');
	for (const frag of TOOL_FRAGMENTS[file] ?? []) {
		if (!text.includes(frag)) throw new Error(`${file}: no fragment ${frag}`);
		text = text.replace(frag, '');
	}
	return text;
};

test.each(ENGINE_SOURCES)('%s does not name the profiles of the owner', (file) => {
	const text = readForProfiles(file);
	const hits = PROFILES.flatMap((p) => profileHits(text, p));
	expect(hits).toStrictEqual([]);
});

test.each([
	["cfg.profile === 'contracts'", 'contracts'],
	["['node', 'infra']", 'infra'],
	["['node', 'infra']", 'node'],
	['--profile node', 'node'],
	['profile infra', 'infra'],
])('the profile guard catches: %s', (sample, name) => {
	expect(profileHits(sample, name).length).toBeGreaterThan(0);
});

test.each(['node_modules', 'pins.node', "from 'node:fs'", 'engines.node'])(
	'the profile guard does not catch: %s',
	(sample) => {
		expect(profileHits(sample, 'node')).toStrictEqual([]);
	},
);

// Side guard: engine tests do not know the owner's canon. The boundary is the file name prefix:
// the canon side is owner-*.test.ts and testkit-owner*.ts, the rest is the engine side.
const ENGINE_SIDE: readonly string[] = readdirSync(ENGINE_DIR)
	.filter((f) => f.endsWith('.test.ts') || (f.startsWith('testkit') && f.endsWith('.ts')))
	.filter((f) => !f.startsWith('owner-') && !f.startsWith('testkit-owner'))
	.toSorted();

// The listed fragments of the engine side are read apart from the rest of the text: file → fragments, one
// per occurrence; a fragment the file does not hold is a violation.
const ENGINE_OWN_PLACE: Readonly<Record<string, readonly string[]>> = {
	// Tests of the sources: their place on disk is the src/ directory of the engine itself.
	'pr-base.test.ts': [
		'scanSync(import.meta.dir)',
		'join(import.meta.dir, f)',
		'scanSync(import.meta.dir)',
		'join(import.meta.dir, f)',
	],
	// The repository root is not a canon package.
	'repo-walk.test.ts': ["join(import.meta.dir, '..', '..', '..')"],
	'testkit.ts': ['repoRoot(import.meta.dir, process.cwd())'],
	// The probe set outside the repository imports testkit by an absolute path.
	'testkit.test.ts': ["join(import.meta.dir, 'testkit.ts')"],
	// The CLI test reads the neighbouring repo-rules package, not the canon.
	'cli.test.ts': ["join(import.meta.dir, '../../repo-rules/src/cli.mjs')"],
	// The stand-in canon "acme" writes an entry that calls the engine's start.mjs by an absolute path.
	'testkit-acme.ts': [
		"join(import.meta.dir, 'start.mjs')",
		"new URL('..', import.meta.url)",
		// package.json of the engine itself: the output of --version is compared with its version.
		"join(import.meta.dir, '..', 'package.json')",
	],
	// The text of the probe entry, like that of a canon package.
	'start.test.ts': ["new URL('..', import.meta.url)"],
	// The expected text of the entry of a created canon package.
	'create.test.ts': ["new URL('..', import.meta.url)"],
	// The source guard reads the engine's src/; two fragments of guardrails-markdownlint.ts, fragments of main.ts and create.ts
	// and five samples are its data.
	'source-guards.test.ts': [
		'join(import.meta.dir, file)',
		"join(import.meta.dir, 'main.ts')",
		'scanSync(import.meta.dir)',
		'join(import.meta.dir, f)',
		'readdirSync(import.meta.dir)',
		"new URL('./markdownlint-run.ts', import.meta.url)",
		"new URL('./markdownlint-run.bunfig.toml', import.meta.url)",
		"new URL('../package.json', import.meta.url)",
		// The same place in author-main.ts is a sample of the guard.
		"new URL('../package.json', import.meta.url)",
		"new URL('../template/', import.meta.url)",
		'join(import.meta.dir, file)',
		"join(dirname(fileURLToPath(import.meta.url)), '..', 'canon')",
		"'import.meta.dir'",
		"'__dirname'",
		"import.meta.resolve('markdownlint-cli2')",
		"'import.meta.main'",
	],
};
// Places where `node` is a tool (a pin, engines.node), not a profile.
const ENGINE_TOOL_FRAGMENTS: Readonly<Record<string, readonly string[]>> = {
	'toolchain-pins.test.ts': Array.from({ length: 5 }, () => "tool: 'node'"),
	'check.test.ts': ['"node": "^24"', '"node": "^24"'],
	'rule-samples.test.ts': ['"node": "^24"'],
	'canon-pins.test.ts': [
		"['node']",
		'needs the "node" pin',
		'needs the "node" pin',
		"{ node: '26.8.1' }, 'node'",
		"{}, 'node'",
	],
	// The node binary runs the canon entry.
	'start.test.ts': ["spawnSync('node'", "join(dir, 'node')", "const TOOL = 'node'"],
	// The node binary runs the stack-engine entry: under node and through a link without bun on PATH.
	'author.test.ts': ["spawnSync('node'", "join(dir, 'node')"],
	'deps.test.ts': ['"node": "^24"', '"node": "^25"', '"node": 20'],
	'testkit.ts': ['"node": ">=26.8.1"'],
	// The node binary runs repo-rules as a separate program to compare it with the in-process reader.
	'cli.test.ts': ["['node', RR_BIN, ...args]"],
};

// The owner's name in the text of the engine side, one fragment per occurrence (check (e)).
const ENGINE_OWNER_FRAGMENTS: Readonly<Record<string, readonly string[]>> = {
	// The negative assertion of the acme end-to-end test: output on the acme canon carries no names of the owner, so
	// the search regex names them itself.
	'acme.test.ts': ['/alxwlw|\\.stack\\.jsonc|\\bstack\\b/g'],
};

// Removes the fragments one occurrence each; a missing fragment is returned as a violation of its own check.
const withoutFragments = (
	text: string,
	frags: readonly string[],
	check: string,
): { text: string; missing: string[] } => {
	const missing: string[] = [];
	let rest = text;
	for (const frag of frags) {
		if (!rest.includes(frag)) missing.push(`${check}: missing fragment ${frag}`);
		else rest = rest.replace(frag, '');
	}
	return { text: rest, missing };
};

const IMPORT_OWNER =
	/\b(?:from|import|require)\s*\(?\s*(['"`])(\.\/(?:testkit-owner[\w.-]*|owner-[\w.-]*|cli\.mjs))\1/g;
const OWNER_TEXT =
	/packages\/stack|(['"`])packages\1\s*[,+]\s*(['"`])stack\2|(['"`])packages\/\3\s*\+\s*(['"`])stack\4|\bfixtures\b|\bcanonDir\b/g;
const IMPORT_META = /\bimport\.meta(?:\.\w+)?|\b__dirname\b|\b__filename\b/g;
const OWNER_IMPORT_OK = /from '@alxwlw\/repo-rules'|import\('@alxwlw\/repo-rules'\)/g;

// All files of the engine package, by name: the layout guard checks them against the canon side.
const ENGINE_FILES = readdirSync(ENGINE_DIR).toSorted();

// A way out of the engine into a canon package. A relative exit from packages/engine/src is closed as a whole: nothing
// it needs lies next to the engine: a canon, the owner's or someone else's, lives in its own repository. A `../../repo-rules/…` path in text is
// allowed: repo-rules is a product package on the engine side, this check does not touch it.
const PACKAGE_IMPORT = /\b(?:from|import|require)\s*\(?\s*(['"`])(\.\.\/[^'"`]*)\1/g;
const PACKAGE_TEXT = /packages\/stack|\.\.\/stack\/|(['"`])(?:\.\.|packages)\1\s*,\s*\1stack\1/g;

// Lines `import: <specifier>`, then `text: <match>`, each in its place in the text.
function packageEscapes(text: string): string[] {
	return [
		...[...text.matchAll(PACKAGE_IMPORT)].map((m) => `import: ${m[2]}`),
		...[...text.matchAll(PACKAGE_TEXT)].map((m) => `text: ${m[0]}`),
	];
}

// Violations of an engine-side file by checks (a)–(e) in this order: "<check>: <fragment>".
function sideViolations(file: string, text?: string): string[] {
	const source = text ?? readFileSync(join(ENGINE_DIR, file), 'utf8');
	const out: string[] = [];
	// (a) import of helpers and tests of the canon side and of the cli.mjs entry
	for (const m of source.matchAll(IMPORT_OWNER)) out.push(`import: ${m[2]}`);
	// (b) a path into a canon package, fixtures, canonDir
	for (const m of source.matchAll(OWNER_TEXT)) out.push(`text: ${m[0]}`);
	// (c) import.meta — only in the fragments of ENGINE_OWN_PLACE
	const place = withoutFragments(source, ENGINE_OWN_PLACE[file] ?? [], 'import.meta');
	out.push(...place.missing);
	for (const m of place.text.matchAll(IMPORT_META)) out.push(`import.meta: ${m[0]}`);
	// (d) names of the owner's profiles, except `node` as a tool in ENGINE_TOOL_FRAGMENTS
	const tool = withoutFragments(source, ENGINE_TOOL_FRAGMENTS[file] ?? [], 'profile');
	out.push(...tool.missing);
	for (const p of PROFILES) {
		for (const hit of profileHits(tool.text, p)) out.push(`profile: ${hit}`);
	}
	// (e) alxwlw — only in an import of @alxwlw/repo-rules
	const named = withoutFragments(
		source.replace(OWNER_IMPORT_OK, ''),
		ENGINE_OWNER_FRAGMENTS[file] ?? [],
		'owner',
	);
	out.push(...named.missing);
	for (const m of named.text.matchAll(/\S*alxwlw\S*/g)) {
		out.push(`owner: ${m[0]}`);
	}
	return out;
}

test('engine side: the files are listed, the canon side is not among them', () => {
	expect(ENGINE_SIDE).toContain('testkit.ts');
	expect(ENGINE_SIDE).toContain('acme.test.ts');
	expect(ENGINE_SIDE).toContain('source-guards.test.ts');
	expect(
		ENGINE_SIDE.filter((f) => f.startsWith('owner-') || f.startsWith('testkit-owner')),
	).toStrictEqual([]);
	expect(ENGINE_SIDE).toStrictEqual(ENGINE_SIDE.toSorted());
});

test('the engine side does not know the canon of the owner: every file is clean', () => {
	const dirty = Object.fromEntries(
		ENGINE_SIDE.map((f) => [f, sideViolations(f)] as const).filter(([, v]) => v.length > 0),
	);
	expect(dirty).toStrictEqual({});
});

test('ENGINE_OWN_PLACE, ENGINE_TOOL_FRAGMENTS and ENGINE_OWNER_FRAGMENTS name only engine-side files', () => {
	for (const f of [
		...Object.keys(ENGINE_OWN_PLACE),
		...Object.keys(ENGINE_TOOL_FRAGMENTS),
		...Object.keys(ENGINE_OWNER_FRAGMENTS),
	]) {
		expect(ENGINE_SIDE).toContain(f);
	}
});

test.each([
	["import { OWNER_CANON } from './testkit-owner.ts';", ['import: ./testkit-owner.ts']],
	[
		"import { initRepo } from './testkit-owner-acceptance.ts';",
		['import: ./testkit-owner-acceptance.ts'],
	],
	["await import('./testkit-owner.ts')", ['import: ./testkit-owner.ts']],
	["import { x } from './owner-dogfood.test.ts';", ['import: ./owner-dogfood.test.ts']],
	[`join(ROOT, 'packages/${STACK}/canon')`, [`text: packages/${STACK}`]],
	[`join(ROOT, 'packages', '${STACK}')`, [`text: 'packages', '${STACK}'`]],
	[`join(ROOT, \`packages\`, \`${STACK}\`)`, [`text: \`packages\`, \`${STACK}\``]],
	[`join(ROOT, "packages", "${STACK}")`, [`text: "packages", "${STACK}"`]],
	["'packages/' + 'stack'", ["text: 'packages/' + 'stack'"]],
	["import { OWNER_CANON as C } from './testkit-owner.ts';", ['import: ./testkit-owner.ts']],
	['await import("./testkit-owner.ts")', ['import: ./testkit-owner.ts']],
	['await import(`./owner-dogfood.test.ts`)', ['import: ./owner-dogfood.test.ts']],
	["await import(\n\t'./testkit-owner.ts',\n)", ['import: ./testkit-owner.ts']],
	["import { x } from './cli.mjs';", ['import: ./cli.mjs']],
	["const FIXTURES = 'fixtures';", ['text: fixtures']],
	['canonDir()', ['text: canonDir']],
	["join(import.meta.dir, '..', 'canon')", ['import.meta: import.meta.dir']],
	["join(__dirname, '..', 'canon')", ['import.meta: __dirname']],
	["readFileSync(__filename, 'utf8')", ['import.meta: __filename']],
	["require('./testkit-owner.ts')", ['import: ./testkit-owner.ts']],
	["profile: 'node'", ["profile: 'node'"]],
	['profile: "node"', ['profile: "node"']],
	['`--profile node`', ['profile: --profile node']],
	["['--profile', 'contracts']", ["profile: 'contracts'"]],
	["appliesTo: ['infra']", ["profile: 'infra'"]],
	["'@alxwlw/canon'", ["owner: '@alxwlw/canon'"]],
	[
		"'github>alxwlw/stack//renovate/canon.json5#v1'",
		["owner: 'github>alxwlw/stack//renovate/canon.json5#v1'"],
	],
])('the side guard catches: %s', (sample, expected) => {
	expect(sideViolations('sample.test.ts', sample)).toStrictEqual(expected);
});

test.each([
	"import { main } from '@alxwlw/repo-rules';",
	"await import('@alxwlw/repo-rules')",
	"import { ROOT } from './testkit.ts';",
	"pins: { node: '25.4.1' }",
	'\'node = "25.4.1"\\n\'',
	"profile: 'app'",
	"join(ROOT, 'packages', 'other')",
	"import { x } from './cli.test.ts';",
	"'@test/stack'",
])('the side guard does not catch: %s', (sample) => {
	expect(sideViolations('sample.test.ts', sample)).toStrictEqual([]);
});

test('a table fragment is subtracted from the check, and its absence is a violation', () => {
	const files = new Set([
		...Object.keys(ENGINE_OWN_PLACE),
		...Object.keys(ENGINE_TOOL_FRAGMENTS),
		...Object.keys(ENGINE_OWNER_FRAGMENTS),
	]);
	for (const file of files) {
		const place = ENGINE_OWN_PLACE[file] ?? [];
		const tool = ENGINE_TOOL_FRAGMENTS[file] ?? [];
		const named = ENGINE_OWNER_FRAGMENTS[file] ?? [];
		expect(sideViolations(file, [...place, ...tool, ...named].join('\n'))).toStrictEqual([]);
		expect(sideViolations(file, '')).toStrictEqual([
			...place.map((f) => `import.meta: missing fragment ${f}`),
			...tool.map((f) => `profile: missing fragment ${f}`),
			...named.map((f) => `owner: missing fragment ${f}`),
		]);
	}
});

const ACME_NEGATIVE = '/alxwlw|\\.stack\\.jsonc|\\bstack\\b/g';

test('exception (e): the acme.test.ts fragment passes, another owner name in it and the same fragment in another file do not', () => {
	expect(sideViolations('acme.test.ts', `t.match(${ACME_NEGATIVE})`)).toStrictEqual([]);
	expect(
		sideViolations('acme.test.ts', `t.match(${ACME_NEGATIVE}); '@alxwlw/canon'`),
	).toStrictEqual(["owner: '@alxwlw/canon'"]);
	expect(sideViolations('sample.test.ts', `t.match(${ACME_NEGATIVE})`)).toStrictEqual([
		`owner: t.match(${ACME_NEGATIVE})`,
	]);
});

test('layout: the canon package holds the canon entry and tests, the engine package none of them', () => {
	expect(ENGINE_FILES).toContain('main.ts');
	expect(ENGINE_FILES).toContain('testkit.ts');
	expect(
		ENGINE_FILES.filter(
			(f) => f === 'cli.mjs' || f.startsWith('owner-') || f.startsWith('testkit-owner'),
		),
	).toStrictEqual([]);
});

test('the engine does not reach into a canon package: no file of packages/engine/src', () => {
	const hits = Object.fromEntries(
		ENGINE_FILES.map(
			(f) => [f, packageEscapes(readFileSync(join(ENGINE_DIR, f), 'utf8'))] as const,
		).filter(([, v]) => v.length > 0),
	);
	expect(hits).toStrictEqual({});
});

test.each([
	[
		"import { main } from '../../stack/src/cli.mjs';",
		['import: ../../stack/src/cli.mjs', 'text: ../stack/'],
	],
	["import pkg from '../package.json' with { type: 'json' };", ['import: ../package.json']],
	['await import("../x.ts")', ['import: ../x.ts']],
	['require(`../../stack/package.json`)', ['import: ../../stack/package.json', 'text: ../stack/']],
	[`readFileSync(join(ROOT, 'packages/${STACK}/schema.json'))`, [`text: packages/${STACK}`]],
	["join(import.meta.dir, '..', '..', 'stack', 'canon')", ["text: '..', 'stack'"]],
	['join(dir, "..", "stack")', ['text: "..", "stack"']],
	[`join(ROOT, 'packages', '${STACK}')`, [`text: 'packages', '${STACK}'`]],
	["const p = '../../stack/canon';", ['text: ../stack/']],
])('a way out to the canon is caught: %s', (sample, expected) => {
	expect(packageEscapes(sample)).toStrictEqual(expected);
});

test.each([
	"import { main } from '@alxwlw/stack-engine';",
	"import { run } from '@alxwlw/repo-rules';",
	"import { canonFor } from './canon.ts';",
	"join(import.meta.dir, '../../repo-rules/src/cli.mjs')",
	"join(import.meta.dir, '..', '..', '..')",
	"join(ROOT, 'packages', 'engine')",
	"const name = 'stack';",
])('not a way out to the canon, not caught: %s', (sample) => {
	expect(packageEscapes(sample)).toStrictEqual([]);
});
