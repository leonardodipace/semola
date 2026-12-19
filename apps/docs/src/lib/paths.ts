import { existsSync } from "node:fs";
import { join } from "node:path";

// Astro bundles the pages and these modules, so import.meta.url points into the build
// output, not at this file. Every site command runs from apps/docs/ (`bun run …` there,
// or `bun run docs:*` at the repository root), so paths start at the working directory.
// Check that once, so a run from another folder fails with this message, not ENOENT.
const root = process.cwd();
if (!existsSync(join(root, "astro.config.mjs"))) {
  throw new Error(`Run site commands from the apps/docs/ folder (or bun run docs:* at the repository root). Current folder: ${root}`);
}

/** A path inside apps/docs/. */
export const fromSite = (...parts: string[]) => join(root, ...parts);

/** A path inside the repository, such as docs/meta.json. */
export const fromRepo = (...parts: string[]) => join(root, "..", "..", ...parts);
