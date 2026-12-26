import type { Canon } from './canon.ts';
import type { Finding } from './findings.ts';
import { MOON_TOOLCHAIN_V1, MOON_TOOLCHAINS, type Repo } from './repo.ts';

// .prototools sets the version of a tool: `version` in moon toolchains is a second pin, and after the canon bumps
// the pin, moon drifts from it. A finding for any string version of a pinned tool, even equal to the pin; report only.
export function checkMoonToolchains(repo: Repo, canon: Canon): Finding[] {
	const findings: Finding[] = [];
	for (const [tool, cfg] of Object.entries(repo.moonToolchains ?? {})) {
		if (!Object.hasOwn(canon.pins, tool)) continue;
		const version = (cfg as { version?: unknown } | null)?.version;
		if (typeof version !== 'string') continue;
		findings.push({
			code: 'moon-toolchain-version',
			target: `${MOON_TOOLCHAINS}:${tool}.version`,
			message: `"${version}" pins ${tool} a second time — .prototools owns the version; leave it unset (${tool}: {})`,
		});
	}
	return findings;
}

// moon 2 does not read the MOON_TOOLCHAIN_V1 file as config (no error on invalid YAML, no effect of a pin), so the
// content is neither looked at nor parsed: only the existence of the path matters. Report only; sync leaves the file.
export function checkMoonV1Toolchain(repo: Repo): Finding[] {
	if (!repo.paths.has(MOON_TOOLCHAIN_V1)) return [];
	return [
		{
			code: 'moon-v1-toolchain',
			target: MOON_TOOLCHAIN_V1,
			file: MOON_TOOLCHAIN_V1,
			message: `moon 2 does not read this file — it reads ${MOON_TOOLCHAINS} — so nothing in it applies; move the settings still needed there and delete it`,
		},
	];
}
