// Runs after `astro build`: renders Open Graph images from the built pages,
// then fails the build on CSS that compiles but that browsers would drop.
import { join } from "node:path";
import { hashInlineScripts } from "./csp.ts";
import { renderOgImages } from "./og.js";

const count = await renderOgImages();
console.log(`postbuild: ${count} Open Graph images`);
const scripts = await hashInlineScripts(join(import.meta.dir, "..", "dist"));
console.log(`postbuild: ${scripts} inline scripts allowed by hash`);
await import("./check-css.ts");
