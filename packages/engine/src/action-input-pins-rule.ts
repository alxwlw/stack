import {
	type ActionInputPinParams,
	type InputMismatch,
	inputMismatches,
	wantedValue,
} from './action-input-pins.ts';
import type { Canon } from './canon.ts';
import type { Drift, Finding } from './findings.ts';
import type { Repo } from './repo.ts';
import type { TextEdit } from './text-edits.ts';
import { pinFiles } from './toolchain-pins-rule.ts';

// Пустая запись печатается как "", чтобы находка не оканчивалась пробелом.
const shown = (found: string): string => (found === '' ? '""' : found);

// Расхождения workflow-файлов по порядку путей: у каждого файла — те, что заменяются, и те, что правят руками.
function mismatchesByFile(repo: Repo, canon: Canon, params: ActionInputPinParams) {
	return pinFiles(repo, canon)
		.filter((f) => f.kind === 'workflow')
		.map(({ path, text }) => ({ path, found: inputMismatches(text, params.pins) }))
		.filter((f) => f.found.length > 0);
}

/** Находки со вставками: вход шага расходится с версией канона и значение можно заменить; не больше одной на файл. */
export function planActionInputPins(
	repo: Repo,
	canon: Canon,
	params: ActionInputPinParams,
): Drift[] {
	const drifts: Drift[] = [];
	for (const { path, found } of mismatchesByFile(repo, canon, params)) {
		const fixable = found.flatMap((m) => (m.edit === undefined ? [] : [{ m, edit: m.edit }]));
		if (fixable.length === 0) continue;
		const tails = new Set(
			fixable.map(({ m }) => `the "${m.pin.input}" input of ${m.pin.action} follows the canon`),
		);
		const moves = new Set(
			fixable.map(({ m }) => `${m.pin.tool} ${shown(m.found ?? '')} → ${wantedValue(m.pin)}`),
		);
		const edits: TextEdit[] = fixable.map(({ edit }) => edit);
		drifts.push({
			code: 'action-input-pin',
			target: path,
			file: path,
			message: `${fixable
				.map(
					({ m }) =>
						`${m.pin.tool} ${shown(m.found ?? '')} instead of ${wantedValue(m.pin)} (line ${m.line})`,
				)
				.join(', ')}: ${[...tails].join('; ')}`,
			fix: `${path}: ${[...moves].join(', ')}`,
			change: { kind: 'splice', file: path, edits },
		});
	}
	return drifts;
}

// Текст находки без правки: нет входа, простое значение под якорем (его могут читать другие места)
// или не простое значение.
function manualMessage(m: InputMismatch): string {
	const wanted = wantedValue(m.pin);
	const at = `the "${m.pin.input}" input of ${m.pin.action} (line ${m.line})`;
	if (m.blocked === undefined) {
		return `${m.pin.action} (line ${m.line}) has no "${m.pin.input}" input, the canon sets ${wanted}: add it by hand`;
	}
	if (m.blocked === 'anchor') {
		return `${at} is ${shown(m.found ?? '')} under a YAML anchor that other places may read, the canon sets ${wanted}: set it by hand`;
	}
	return `${at} is not a plain value, the canon sets ${wanted}: set it by hand`;
}

/** Находки без правки: у шага нет входа или значение не заменить вставкой; не больше одной на файл. */
export function checkActionInputPins(
	repo: Repo,
	canon: Canon,
	params: ActionInputPinParams,
): Finding[] {
	const findings: Finding[] = [];
	for (const { path, found } of mismatchesByFile(repo, canon, params)) {
		const manual = found.filter((m) => m.edit === undefined);
		if (manual.length === 0) continue;
		findings.push({
			code: 'action-input-pin',
			target: path,
			file: path,
			message: manual.map(manualMessage).join('; '),
		});
	}
	return findings;
}
