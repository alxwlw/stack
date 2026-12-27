import { renderChanges } from './apply.ts';
import type { Drift } from './findings.ts';
import { spliceText } from './text-edits.ts';
import {
	NO_SCAN,
	type PinChange,
	pinEdits,
	type PinScan,
	type PinSiteKind,
} from './toolchain-pins.ts';

/** For tests: the text with its copies brought to the pins, and a description of the edits; nothing differed — the same text. */
export function rewritePinCopies(
	kind: PinSiteKind,
	text: string,
	pins: Readonly<Record<string, string | undefined>>,
	scan: PinScan = NO_SCAN,
): { text: string; changes: PinChange[] } {
	const { changes, edits } = pinEdits(kind, text, pins, scan);
	return { text: spliceText(text, edits), changes };
}

/** For tests: the result of the fix of a finding over the text of a file. */
export function renderedDrift(file: string, text: string, drift: Drift): string | undefined {
	return renderChanges(new Map([[file, text]]), [drift.change]).get(file);
}
