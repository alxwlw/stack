import type { OxlintConfig, OxlintOverride } from 'oxlint';

export declare const base: OxlintConfig;
export declare const node: OxlintConfig;
export declare const nest: OxlintConfig;
export declare const react: OxlintConfig;
export declare const next: OxlintConfig;
export declare const library: OxlintConfig;
/** What `react` adds to `base`; the consumer sets `files`. */
export declare const reactLayer: Required<Pick<OxlintOverride, 'plugins' | 'env' | 'rules'>>;
/** The override of `base` for files outside the tsc programs, with its `files`. */
export declare const outOfProgramLayer: Required<Pick<OxlintOverride, 'files' | 'rules'>>;
