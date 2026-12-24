import type { OxlintConfig, OxlintOverride } from 'oxlint';

export declare const base: OxlintConfig;
export declare const node: OxlintConfig;
export declare const nest: OxlintConfig;
export declare const react: OxlintConfig;
export declare const next: OxlintConfig;
export declare const library: OxlintConfig;
/** То, что `react` добавляет к `base`; `files` задаёт потребитель. */
export declare const reactLayer: Required<Pick<OxlintOverride, 'plugins' | 'env' | 'rules'>>;
/** Override из `base` для файлов вне tsc-программ, вместе с его `files`. */
export declare const outOfProgramLayer: Required<Pick<OxlintOverride, 'files' | 'rules'>>;
