import type { CheckReport, SyncResult } from './check.ts';
import { type Held, isHeld } from './exceptions.ts';
import { type Finding, isDrift } from './findings.ts';

// The only place where a finding becomes an output line: the line of a blocking one, the line of a held one,
// the hint and the assembly of `check` and `sync` output. Each line carries its own stream.

export type Stream = 'out' | 'err';

export interface Line {
	stream: Stream;
	text: string;
}

/** Print port: one line to one stream. */
export type Print = (stream: Stream, line: string) => void;

export function findingLine(f: Finding): string {
	return `${f.code}: ${f.target} — ${f.message}`;
}

export function allowedLine(f: Held): string {
	return `allowed (${f.suppressedBy.reason}): ${f.target} — ${f.message}`;
}

// The hint under the findings: `<command> sync` closes only a Drift; other findings (such as from deps.ts) are
// reports without action.
export function fixHint(blocking: Finding[], command: string): string {
	const total = blocking.length;
	const bySync = blocking.filter(isDrift).length;
	if (bySync === total) return `${total} finding(s). Fix with: ${command} sync`;
	if (bySync === 0) {
		return `${total} finding(s). ${command} sync does not fix these — fix them by hand (see above)`;
	}
	return `${total} finding(s): ${bySync} fixable with: ${command} sync, ${total - bySync} to fix by hand (see above)`;
}

const err = (text: string): Line => ({ stream: 'err', text });
const out = (text: string): Line => ({ stream: 'out', text });

/** Notes, held, blocking, an empty line and the hint all go to err, code 1; with nothing blocking,
 *  `canon: no drift` comes last, to out, code 0. */
export function checkOutput(report: CheckReport, command: string): { lines: Line[]; code: 0 | 1 } {
	const blocking = report.findings.filter((f) => !isHeld(f));
	const lines = [
		...report.notes.map(err),
		...report.findings.filter(isHeld).map((f) => err(allowedLine(f))),
		...blocking.map((f) => err(findingLine(f))),
	];
	if (blocking.length === 0) return { lines: [...lines, out('canon: no drift')], code: 0 };
	return { lines: [...lines, err(''), err(fixHint(blocking, command))], code: 1 };
}

/** Held ones go to err, then the edits and the summary to out. */
export function syncOutput(result: SyncResult): Line[] {
	return [
		...result.held.map((h) => err(allowedLine(h))),
		...result.applied.map((d) => out(d.fix)),
		out(`canon ${result.applied.length === 0 ? 'already up to date' : 'applied'}`),
	];
}

export function printLines(print: Print, lines: readonly Line[]): void {
	for (const line of lines) print(line.stream, line.text);
}
