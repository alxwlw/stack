import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type Node, type ParseError, parseTree } from 'jsonc-parser';

import type { CanonSettings } from './canon-settings.ts';
import { type Exception, exceptionProblem, exceptionSchema } from './exceptions.ts';

// Allowed top-level keys of the consumer's settings file; schema.json describes the same set.
export const CONFIG_KEYS = ['$schema', 'profile', 'with', 'exceptions'] as const;
// A profile name from the canon settings; the list is checked by readers, not by tsc.
export type Profile = string;

export interface StackConfig {
	profile: Profile;
	with: string[];
	exceptions: Exception[];
}

export class StackConfigError extends Error {}

// The value of a parse tree node. parse from jsonc-parser writes obj[key] = value: a __proto__ key would replace the
// prototype, and a scalar would be lost; here the object is built from own properties, and __proto__ is an ordinary
// key.
function nodeValue(node: Node): unknown {
	if (node.type === 'object') {
		return Object.fromEntries(
			(node.children ?? []).map((prop) => {
				const [key, value] = prop.children ?? [];
				return [key?.value, value ? nodeValue(value) : undefined];
			}),
		);
	}
	if (node.type === 'array') return (node.children ?? []).map(nodeValue);
	return node.value;
}

export function readStackConfig(repoRoot: string, settings: CanonSettings): StackConfig {
	const { configFile, command, profiles } = settings;
	const path = join(repoRoot, configFile);
	if (!existsSync(path)) {
		throw new StackConfigError(
			`${configFile} not found. Create it: ${command} init --profile <profile>`,
		);
	}
	const errors: ParseError[] = [];
	const tree = parseTree(readFileSync(path, 'utf8'), errors, { allowTrailingComma: true });
	if (errors.length) throw new StackConfigError(`${configFile}: does not parse as JSONC`);
	const raw: unknown = tree === undefined ? undefined : nodeValue(tree);
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new StackConfigError(`${configFile}: top level must be an object`);
	}
	const top = raw as Record<string, unknown>;
	// The shape of the file is declared by CONFIG_KEYS, the profiles of the canon settings and EXCEPTION_SHAPES,
	// schema.json is built from them: an extra key is a typo, not an extension.
	const unknownKey = Object.keys(top).find((k) => !(CONFIG_KEYS as readonly string[]).includes(k));
	if (unknownKey !== undefined) {
		throw new StackConfigError(
			`${configFile}: unknown key ${JSON.stringify(unknownKey)}, expected one of: ${CONFIG_KEYS.join(', ')}`,
		);
	}
	if (top.$schema !== undefined && typeof top.$schema !== 'string') {
		throw new StackConfigError(`${configFile}: "$schema" must be a string`);
	}
	const profile = top.profile;
	if (typeof profile !== 'string' || !profiles.includes(profile)) {
		throw new StackConfigError(
			`${configFile}: profile="${String(profile)}", expected one of: ${profiles.join(', ')}`,
		);
	}
	// The default is only for an absent key: the schema forbids null just like a non-array.
	const groups = top.with === undefined ? [] : top.with;
	if (!Array.isArray(groups) || groups.some((g) => typeof g !== 'string')) {
		throw new StackConfigError(`${configFile}: "with" must be an array of strings`);
	}
	const exceptions = top.exceptions === undefined ? [] : top.exceptions;
	if (!Array.isArray(exceptions))
		throw new StackConfigError(`${configFile}: "exceptions" must be an array`);
	for (const e of exceptions) {
		const problem = exceptionProblem(e);
		if (problem) throw new StackConfigError(`${configFile}: ${problem}`);
	}
	return {
		profile,
		with: groups as string[],
		exceptions: exceptions as Exception[],
	};
}

// The JSON Schema of the file for editors: built from the same constants as the reader. `schema.json` of the owner's
// canon package equals its result (the test is on the canon side). A property without a key in CONFIG_KEYS and a key
// without a property do not pass tsc.
export function stackConfigSchema(
	settings: CanonSettings,
	groups: readonly string[],
): Record<string, unknown> {
	const properties: Record<(typeof CONFIG_KEYS)[number], unknown> = {
		$schema: { type: 'string' },
		profile: {
			type: 'string',
			enum: [...settings.profiles],
			description: 'Repo profile: picks which canon verbatim files get synced.',
		},
		with: {
			type: 'array',
			description: [
				'Opt-in canon groups.',
				...Object.entries(settings.deprecatedGroups).map(
					([name, reason]) => `"${name}" is deprecated and does nothing: ${reason}`,
				),
			].join(' '),
			items: { type: 'string', enum: [...groups] },
		},
		exceptions: {
			type: 'array',
			description: `An exception holds its item back in both \`${settings.command} check\` (the finding is suppressed and reported as allowed) and \`${settings.command} sync\` (the item is left untouched). Each exception addresses exactly one canon file or exactly one catalog entry. An optional "rule" narrows the exception to the findings of one rule.`,
			items: exceptionSchema(),
		},
	};
	return {
		$schema: 'http://json-schema.org/draft-07/schema#',
		title: `${settings.command} config (${settings.configFile})`,
		type: 'object',
		properties,
		required: ['profile'],
		additionalProperties: false,
	};
}
