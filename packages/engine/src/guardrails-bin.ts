// The binary of a group tool at exactly the version of the `.prototools` pin: the path from a variable or from
// `proto bin`, then always a version probe. Only the probe catches an untrusted `.prototools` (proto silently
// ignores the pins) and a stale variable. What to look for and how to read the version is in the entry (`ProtoBinary`).

import { parsePins } from './canon.ts';
import type { GuardrailLaunch } from './guardrails-port.ts';
import {
	failureReason,
	type GuardrailRun,
	type ProtoBinary,
	type Unavailable,
} from './guardrails-tool.ts';

export interface LocatedTool {
	bin: string;
	version: string;
}

export function repoPins(prototools: string | undefined): Record<string, string> | Unavailable {
	if (prototools === undefined) return { unavailable: '.prototools is missing' };
	try {
		return parsePins(prototools);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		return { unavailable: `.prototools does not parse: ${msg}` };
	}
}

export function binVar(proto: string): string {
	return `${proto.toUpperCase()}_BIN`;
}

function isUnavailable(v: Record<string, string> | Unavailable): v is Unavailable {
	return typeof v.unavailable === 'string';
}

function firstLine(text: string): string {
	return text.split('\n')[0]?.trim() ?? '';
}

function ndjsonMessage(line: string): { type?: unknown; message?: unknown } | undefined {
	try {
		const v: unknown = JSON.parse(line);
		return typeof v === 'object' && v !== null ? v : undefined;
	} catch {
		return undefined;
	}
}

// `proto bin` prints a bare path or NDJSON (in an agent's environment): the path is the message of the last line,
// the error is the message of the first line with type "error".
export function protoBinPath(run: GuardrailRun): string | Unavailable {
	const lines = run.out.split('\n').filter((l) => l.trim() !== '');
	if (run.code !== 0) {
		for (const l of lines) {
			const m = l.startsWith('{') ? ndjsonMessage(l) : undefined;
			if (m?.type === 'error' && typeof m.message === 'string') {
				const reason = firstLine(m.message);
				if (reason !== '') return { unavailable: reason };
			}
		}
		return { unavailable: failureReason(run) };
	}
	const last = lines.at(-1)?.trim();
	if (last === undefined) return { unavailable: 'printed no path' };
	if (!last.startsWith('{')) return last;
	const m = ndjsonMessage(last);
	if (typeof m?.message === 'string' && m.message.trim() !== '') return m.message.trim();
	return { unavailable: 'printed no path' };
}

export function locateTool(
	binary: ProtoBinary,
	pins: Record<string, string> | Unavailable,
	binEnv: NodeJS.ProcessEnv,
	launch: GuardrailLaunch,
): LocatedTool | Unavailable {
	if (isUnavailable(pins)) return pins;
	const tool = binary.proto;
	const pin = pins[tool];
	if (pin === undefined) return { unavailable: `.prototools has no ${tool} pin` };

	const variable = binVar(tool);
	const fromVar = binEnv[variable];
	const viaVar = fromVar !== undefined && fromVar !== '';
	let bin: string;
	if (viaVar) {
		bin = fromVar;
	} else {
		const found = protoBinPath(launch('proto', ['bin', tool]));
		if (typeof found !== 'string')
			return { unavailable: `proto bin ${tool}: ${found.unavailable}` };
		bin = found;
	}

	const probe = launch(bin, [...binary.versionArgv]);
	if (probe.code !== 0) {
		const origin = viaVar ? `${variable}=${bin}` : bin;
		return { unavailable: `${origin}: ${failureReason(probe)}` };
	}
	const version = binary.version(probe.out);
	if (version === undefined) return { unavailable: `${bin} printed no ${tool} version` };
	if (version !== pin) {
		const tail = viaVar ? ` (from ${variable})` : '';
		return { unavailable: `${tool} ${version} at ${bin}, .prototools pins ${pin}${tail}` };
	}
	return { bin, version };
}
