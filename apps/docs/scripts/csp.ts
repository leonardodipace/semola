// Runs after `astro build`: replaces 'unsafe-inline' in the script-src of
// dist/_headers with the hash of every inline script the build produced (the
// theme bootstrap, the analytics loader and the small scripts Astro inlines),
// so no other inline script runs.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

const dist = join(import.meta.dir, "..", "dist");
// Scripts without a src. JSON-LD is data, which the browser never runs.
const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)(?![^>]*application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/g;

const hashes = new Set<string>();
for (const file of new Glob("**/*.html").scanSync(dist)) {
  for (const [, body] of readFileSync(join(dist, file), "utf8").matchAll(INLINE_SCRIPT)) {
    hashes.add(`'sha256-${createHash("sha256").update(body!).digest("base64")}'`);
  }
}

const headersFile = join(dist, "_headers");
const headers = readFileSync(headersFile, "utf8");
const marker = "script-src 'self' 'unsafe-inline'";
if (!headers.includes(marker)) throw new Error(`csp: no "${marker}" in _headers to replace`);
const updated = headers.replace(marker, `script-src 'self' ${[...hashes].sort().join(" ")}`);
// Cloudflare drops a _headers line over 2,000 characters.
if (Math.max(...updated.split("\n").map((line) => line.length)) > 2000) {
  throw new Error(`csp: ${hashes.size} script hashes make a _headers line too long for Cloudflare. Move inline scripts to files.`);
}
writeFileSync(headersFile, updated);
console.log(`csp: ${hashes.size} inline scripts allowed by hash`);
