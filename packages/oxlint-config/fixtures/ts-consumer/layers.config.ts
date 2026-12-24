// Конфиг потребителя: обе формы из README (раздел «Rule layers»). Им же тесты гоняют слои.
import { node, outOfProgramLayer, reactLayer } from '@alxwlw/oxlint-config';
import type { OxlintConfig } from 'oxlint';

const config: OxlintConfig = {
	extends: [node],
	overrides: [
		{
			...reactLayer,
			files: ['**/react-hooks.tsx'],
			rules: { ...reactLayer.rules, 'react/refs': 'error', 'react/set-state-in-effect': 'error' },
		},
		{ ...outOfProgramLayer, files: ['**/type-aware.ts'] },
	],
};

export default config;
