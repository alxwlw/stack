// The lines of a text that hold Cyrillic, as `file:line`: what the guards of the language report. Shared by the guard
// of the engine's repository and by the guard of a canon of the same author.
const CYRILLIC = /\p{Script=Cyrillic}/u;

export const cyrillicLines = (file: string, text: string): string[] =>
	text.split('\n').flatMap((line, i) => (CYRILLIC.test(line) ? [`${file}:${i + 1}`] : []));
