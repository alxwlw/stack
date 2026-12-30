import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { ROOT } from '../packages/engine/src/testkit.ts';
import { runStep } from '../packages/engine/src/testkit-step.ts';

// The ~/.gitconfig of a self-hosted runner is shared by all repositories: the git-identity input writes its own file per
// job. The step runs as it is, the real git is asked.
type Step = { if?: string; run?: string; shell?: string };
const action = parseYaml(readFileSync(join(ROOT, '.github/actions/setup/action.yml'), 'utf8')) as {
	inputs: Record<string, { default?: string }>;
	runs: { steps: Step[] };
};
const step = action.runs.steps.find((s) => s.run?.includes('stack-setup.gitconfig'));

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Job = { dir: string; home: string; temp: string; githubEnv: string };

/** A fresh job: HOME, RUNNER_TEMP and an empty GITHUB_ENV. `homeName` is the name of the HOME directory. */
function job(homeName = 'home'): Job {
	const dir = mkdtempSync(join(tmpdir(), 'stack-identity-'));
	dirs.push(dir);
	const home = join(dir, homeName);
	const temp = join(dir, 'temp');
	mkdirSync(home);
	mkdirSync(temp);
	const githubEnv = join(dir, 'github_env');
	writeFileSync(githubEnv, '');
	return { dir, home, temp, githubEnv };
}

function write(path: string, text: string): string {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	return path;
}

const own = (j: Job): string => join(j.temp, 'stack-setup.gitconfig');

// The environment holds only what is named: git must not see the settings of the machine that runs the tests.
function env(j: Job, extra: Record<string, string>): Record<string, string> {
	return {
		PATH: process.env.PATH ?? '',
		HOME: j.home,
		GIT_CONFIG_NOSYSTEM: '1',
		...extra,
	};
}

/** The step; returns the environment of the next steps: what there was plus what was written to GITHUB_ENV. */
function setup(j: Job, extra: Record<string, string> = {}): Record<string, string> {
	writeFileSync(j.githubEnv, '');
	const r = runStep(step, {
		cwd: j.dir,
		env: env(j, { RUNNER_TEMP: j.temp, GITHUB_ENV: j.githubEnv, ...extra }),
	});
	expect({ status: r.status, stderr: r.stderr }).toStrictEqual({ status: 0, stderr: '' });
	const exported = readFileSync(j.githubEnv, 'utf8')
		.split('\n')
		.filter(Boolean)
		.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]);
	return env(j, { ...extra, ...Object.fromEntries(exported) });
}

function git(e: Record<string, string>, cwd: string, ...args: string[]): string {
	const r = spawnSync('git', args, { cwd, env: e, encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`git ${args.join(' ')}: code ${r.status}: ${r.stderr}`);
	return r.stdout.trimEnd();
}

/** A new repository with one commit: the branch, the author and the committer. */
function commit(j: Job, e: Record<string, string>, repoConfig: string[][] = []): string {
	const repo = mkdtempSync(join(j.dir, 'repo-'));
	git(e, repo, 'init', '-q');
	for (const [key, value] of repoConfig) git(e, repo, 'config', key as string, value as string);
	git(e, repo, 'commit', '-q', '--allow-empty', '-m', 'x');
	return git(e, repo, 'log', '-1', '--format=%D|%an <%ae>|%cn <%ce>');
}

const CI = 'ci <ci@example.invalid>';
const read = (j: Job, e: Record<string, string>, key: string): string =>
	git(e, j.dir, 'config', '--get-all', key);

describe('setup: git-identity', () => {
	test('empty HOME: the commit passes, author ci, branch main, no ~/.gitconfig is created', () => {
		const j = job();
		const e = setup(j);
		expect(e.GIT_CONFIG_GLOBAL).toBe(own(j));
		expect(commit(j, e)).toBe(`HEAD -> main|${CI}|${CI}`);
		expect(existsSync(join(j.home, '.gitconfig'))).toBe(false);
	});

	test('a foreign name in ~/.gitconfig is overridden, the rest is visible, the file is untouched', () => {
		const j = job();
		const text =
			'[user]\n\tname = other\n\temail = other@example.invalid\n' +
			'[init]\n\tdefaultBranch = trunk\n[safe]\n\tdirectory = /srv/repo\n';
		const home = write(join(j.home, '.gitconfig'), text);
		const e = setup(j);
		expect(commit(j, e)).toBe(`HEAD -> main|${CI}|${CI}`);
		expect(read(j, e, 'safe.directory')).toBe('/srv/repo');
		expect(readFileSync(home, 'utf8')).toBe(text);
	});

	test.each([
		['$XDG_CONFIG_HOME/git/config', 'xdg'],
		['~/.config/git/config without XDG_CONFIG_HOME', undefined],
	])('settings are visible: %s', (_, xdg) => {
		const j = job();
		const base = xdg === undefined ? join(j.home, '.config') : join(j.dir, xdg);
		write(join(base, 'git', 'config'), '[probe]\n\tfrom = xdg\n');
		const e = setup(j, xdg === undefined ? {} : { XDG_CONFIG_HOME: base });
		expect(read(j, e, 'probe.from')).toBe('xdg');
	});

	test('the order is that of git: ~/.gitconfig overrides the XDG config', () => {
		const j = job();
		write(join(j.home, '.config', 'git', 'config'), '[probe]\n\tfrom = xdg\n');
		write(join(j.home, '.gitconfig'), '[probe]\n\tfrom = home\n');
		const e = setup(j);
		expect(read(j, e, 'probe.from')).toBe('xdg\nhome');
		expect(git(e, j.dir, 'config', '--get', 'probe.from')).toBe('home');
	});

	test('a set GIT_CONFIG_GLOBAL: its settings are visible, ~/.gitconfig and XDG are not', () => {
		const j = job();
		write(join(j.home, '.gitconfig'), '[probe]\n\tfrom = home\n');
		write(join(j.home, '.config', 'git', 'config'), '[probe]\n\tfrom = xdg\n');
		const custom = write(join(j.dir, 'custom'), '[probe]\n\tfrom = custom\n');
		const e = setup(j, { GIT_CONFIG_GLOBAL: custom });
		expect(e.GIT_CONFIG_GLOBAL).toBe(own(j));
		expect(read(j, e, 'probe.from')).toBe('custom');
		expect(commit(j, e)).toBe(`HEAD -> main|${CI}|${CI}`);
		expect(readFileSync(custom, 'utf8')).toBe('[probe]\n\tfrom = custom\n');
	});

	test('an empty GIT_CONFIG_GLOBAL is the same as an unset one', () => {
		const j = job();
		write(join(j.home, '.gitconfig'), '[probe]\n\tfrom = home\n');
		const e = setup(j, { GIT_CONFIG_GLOBAL: '' });
		expect(read(j, e, 'probe.from')).toBe('home');
	});

	test('a setting of the repository itself is stronger', () => {
		const j = job();
		const e = setup(j);
		expect(commit(j, e, [['user.name', 'local']])).toBe(
			'HEAD -> main|local <ci@example.invalid>|local <ci@example.invalid>',
		);
	});

	test('a HOME path with a space: the settings are visible', () => {
		const j = job('home dir');
		write(join(j.home, '.gitconfig'), '[probe]\n\tfrom = home\n');
		const e = setup(j);
		expect(read(j, e, 'probe.from')).toBe('home');
	});

	test('the file of a past job in RUNNER_TEMP is rewritten, not appended to', () => {
		const j = job();
		writeFileSync(own(j), '[probe]\n\tfrom = stale\n');
		const e = setup(j);
		expect(git(e, j.dir, 'config', '--default', 'none', '--get', 'probe.from')).toBe('none');
	});

	test('a repeated call changes nothing: what was added between the calls survives', () => {
		const j = job();
		write(join(j.home, '.gitconfig'), '[probe]\n\tfrom = home\n');
		const first = setup(j);
		git(first, j.dir, 'config', '--global', 'probe.added', 'by-job');
		git(first, j.dir, 'config', '--global', 'user.name', 'by-job');
		const before = readFileSync(own(j), 'utf8');
		const second = setup(j, { GIT_CONFIG_GLOBAL: own(j) });
		expect(readFileSync(own(j), 'utf8')).toBe(before);
		expect(second.GIT_CONFIG_GLOBAL).toBe(own(j));
		expect(read(j, second, 'probe.from')).toBe('home');
		expect(read(j, second, 'probe.added')).toBe('by-job');
		expect(commit(j, second)).toBe(
			'HEAD -> main|by-job <ci@example.invalid>|by-job <ci@example.invalid>',
		);
	});

	// actions/checkout with submodules does `git config --global include.path <file with the token>`.
	test.each([
		['the former config is ~/.gitconfig', false],
		['GIT_CONFIG_GLOBAL is set beforehand', true],
	])('after the step include.path can be written, the former settings survive: %s', (_, preset) => {
		const j = job();
		const previous = write(
			preset ? join(j.dir, 'custom') : join(j.home, '.gitconfig'),
			'[probe]\n\tfrom = previous\n',
		);
		const e = setup(j, preset ? { GIT_CONFIG_GLOBAL: previous } : {});
		const credentials = write(join(j.dir, 'credentials'), '[probe]\n\ttoken = t\n');
		git(e, j.dir, 'config', '--global', 'include.path', credentials);
		expect(read(j, e, 'probe.from')).toBe('previous');
		expect(read(j, e, 'probe.token')).toBe('t');
	});

	test('the name was in both XDG and ~/.gitconfig: the key has one value, the consumer changes it', () => {
		const j = job();
		const user = '[user]\n\tname = other\n\temail = other@example.invalid\n';
		write(join(j.home, '.config', 'git', 'config'), `${user}[init]\n\tdefaultBranch = trunk\n`);
		write(join(j.home, '.gitconfig'), `${user}[init]\n\tdefaultBranch = trunk\n`);
		const e = setup(j);
		expect(read(j, e, 'user.name')).toBe('ci');
		expect(read(j, e, 'user.email')).toBe('ci@example.invalid');
		expect(read(j, e, 'init.defaultBranch')).toBe('main');
		git(e, j.dir, 'config', '--global', 'user.name', 'mine');
		expect(read(j, e, 'user.name')).toBe('mine');
	});

	test('an [include] of the former config with a name does not override ci', () => {
		const j = job();
		const included = write(
			join(j.dir, 'included'),
			'[user]\n\tname = included\n\temail = included@example.invalid\n[probe]\n\tfrom = included\n',
		);
		// The user section comes before [include]: a key appended into that section would be overridden by the include.
		write(
			join(j.home, '.gitconfig'),
			`[user]\n\tsigningkey = k\n[include]\n\tpath = ${included}\n`,
		);
		const e = setup(j);
		expect(commit(j, e)).toBe(`HEAD -> main|${CI}|${CI}`);
		expect(read(j, e, 'probe.from')).toBe('included');
		expect(read(j, e, 'user.signingkey')).toBe('k');
	});

	test('a config without a trailing newline does not merge with the next one', () => {
		const j = job();
		write(join(j.home, '.config', 'git', 'config'), '[probe]\n\tfrom = xdg');
		write(join(j.home, '.gitconfig'), '[other]\n\tfrom = home');
		const e = setup(j);
		expect(read(j, e, 'probe.from')).toBe('xdg');
		expect(read(j, e, 'other.from')).toBe('home');
		expect(commit(j, e)).toBe(`HEAD -> main|${CI}|${CI}`);
	});

	test('only the owner reads the job file: a former config may hold credentials', () => {
		const j = job();
		writeFileSync(own(j), 'stale', { mode: 0o644 });
		setup(j);
		expect(statSync(own(j)).mode & 0o777).toBe(0o600);
	});

	test('a former config that git cannot parse fails the step, which does not set GIT_CONFIG_GLOBAL', () => {
		const j = job();
		write(join(j.home, '.gitconfig'), '[broken\n');
		const r = runStep(step, {
			cwd: j.dir,
			env: env(j, { RUNNER_TEMP: j.temp, GITHUB_ENV: j.githubEnv }),
		});
		expect(r.status).not.toBe(0);
		expect(readFileSync(j.githubEnv, 'utf8')).toBe('');
	});

	test('without RUNNER_TEMP the step fails, names the variable and does not set GIT_CONFIG_GLOBAL', () => {
		const j = job();
		const r = runStep(step, { cwd: j.dir, env: env(j, { GITHUB_ENV: j.githubEnv }) });
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain('RUNNER_TEMP: RUNNER_TEMP is not set\n');
		expect(readFileSync(j.githubEnv, 'utf8')).toBe('');
	});

	test('off by default, the step runs only on true', () => {
		expect(action.inputs['git-identity']?.default).toBe('false');
		expect(step?.if).toBe("inputs.git-identity == 'true'");
	});
});
