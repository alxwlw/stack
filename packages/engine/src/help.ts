// The text of --help and --version, built from the command table the arguments are parsed by. Pure: the table
// comes in as a parameter, and command.ts is imported for its types only (a value import would be a load cycle).
import type { CanonSource } from './canon.ts';
import type { Command, FlagHelp, HelpText } from './command.ts';

const WIDTH = 100;
// Run by the process entry before the table is consulted, so it has no entry there.
const PASS_THROUGH_ROW = [
	'repo-rules',
	'run the repo-rules of this version; takes its own arguments',
] as const;
const REPO_ROW = [
	'--repo <path>',
	'repository to work on (default: the current directory)',
] as const;

const say = (text: HelpText, source: CanonSource): string =>
	typeof text === 'string' ? text : text(source);

// Two columns: indented by two, the right one starts two past the longest label.
export function columns(rows: readonly (readonly [string, string])[]): string[] {
	const width = Math.max(...rows.map(([label]) => label.length)) + 2;
	return rows.map(([label, text]) => `  ${label.padEnd(width)}${text}`);
}

// Words onto lines of at most WIDTH characters; a longer word keeps a line of its own.
export function wrap(paragraph: string): string[] {
	const [first = '', ...words] = paragraph.split(' ');
	const lines: string[] = [];
	let line = first;
	for (const word of words) {
		if (line.length + 1 + word.length <= WIDTH) line += ` ${word}`;
		else {
			lines.push(line);
			line = word;
		}
	}
	lines.push(line);
	return lines;
}

export function generalHelp(
	source: CanonSource,
	commands: Readonly<Record<string, Command>>,
): string[] {
	const program = source.settings.command;
	const { name, version } = source.manifest;
	return [
		`Usage: ${program} <command> [options]`,
		'',
		`Keeps a repository in line with the canon of ${name} ${version}.`,
		'',
		'Commands:',
		...columns([
			...Object.entries(commands).map(([cmd, c]) => [cmd, say(c.summary, source)] as const),
			PASS_THROUGH_ROW,
		]),
		'',
		'Options:',
		...columns([
			REPO_ROW,
			['-h, --help', `show this help; "${program} <command> --help" describes a command`],
			['--version', 'print the versions of the canon and the engine'],
		]),
	];
}

export function commandHelp(name: string, command: Command, source: CanonSource): string[] {
	const flags = Object.entries(command.flags as Readonly<Record<string, FlagHelp>>).map(
		([flag, described]) => ({
			...described,
			label: described.value === undefined ? `--${flag}` : `--${flag} ${described.value}`,
		}),
	);
	const usage = [
		source.settings.command,
		name,
		...flags.map((f) => (f.required ? f.label : `[${f.label}]${f.repeats ? '...' : ''}`)),
		`[${REPO_ROW[0]}]`,
	].join(' ');
	const about = command.about(source).flatMap((paragraph) => ['', ...wrap(paragraph)]);
	return [
		`Usage: ${usage}`,
		...about,
		'',
		'Options:',
		...columns([
			...flags.map((f) => [f.label, say(f.text, source)] as const),
			REPO_ROW,
			['-h, --help', 'show this help'],
		]),
		'',
		'Exit codes:',
		...Object.entries(command.exits).map(([code, text]) => `  ${code}  ${say(text, source)}`),
	];
}

export function versionLine(source: CanonSource, engineVersion: string): string {
	const { name, version } = source.manifest;
	return `${name} ${version} (engine ${engineVersion})`;
}
