// Types of the "./start" entry for a canon that type-checks its own cli.mjs: TypeScript does not read the JSDoc of
// JavaScript in node_modules. Not named after start.mjs: a declaration of the same name would take start.mjs out of
// the type check of the engine itself.
export function start(packageRoot: URL): Promise<void>;
