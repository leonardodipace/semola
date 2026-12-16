// Runs after `astro build`: renders Open Graph images from the built pages,
// then fails the build on CSS that compiles but that browsers would drop.
import { renderOgImages } from "./og.js";

const count = await renderOgImages();
console.log(`postbuild: ${count} Open Graph images`);
await import("./check-css.ts");
