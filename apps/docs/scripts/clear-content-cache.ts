// Astro caches rendered Markdown in its data store and does not notice changes to
// files that astro.config.mjs imports, such as the Shiki transformers. A stale cache
// once shipped reference copy buttons without their copied state, so every build
// renders the reference docs again. They take under a second.
import { rmSync } from "node:fs";

rmSync("node_modules/.astro/data-store.json", { force: true });
