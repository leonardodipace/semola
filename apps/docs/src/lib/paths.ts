import { existsSync } from "node:fs";
import { join } from "node:path";

// Astro bundles this module, so import.meta.url points into the build output: paths start
// at the working directory instead, which must be apps/docs/ (checked for a clear error).
const root = process.cwd();
if (!existsSync(join(root, "astro.config.mjs"))) {
  throw new Error(`Run site commands from the apps/docs/ folder (or bun run docs:* at the repository root). Current folder: ${root}`);
}

/** A path inside apps/docs/. */
export const fromSite = (...parts: string[]) => join(root, ...parts);
