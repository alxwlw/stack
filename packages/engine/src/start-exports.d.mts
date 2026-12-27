// Types of the "./start" entry for a canon that type-checks its own cli.mjs: TypeScript does not read the JSDoc of
// JavaScript in node_modules. Not named start.d.mts: that name would take start.mjs out of the engine's own type check.
export function start(packageRoot: URL): Promise<void>;
