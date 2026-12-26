// markdownlint-cli2 ships no types: only the part of the API that the runner of the guardrails group
// (markdownlint-run.ts) calls is declared; the parameter fields are taken from the package's JSDoc.
declare module 'markdownlint-cli2' {
	export interface LintResult {
		fileName: string;
		lineNumber: number;
		ruleNames: string[];
		ruleDescription: string;
		errorDetail: string | null;
		severity: string;
	}

	export function main(params: {
		directory: string;
		argv: string[];
		logMessage?: (message: string) => void;
		logError?: (message: string) => void;
		optionsOverride?: {
			fix?: boolean;
			outputFormatters?: [(options: { results: LintResult[] }) => void][];
		};
	}): Promise<number>;
}
