// Replaces 'unsafe-inline' in the script-src of dist/_headers with the hash of
// every inline script the build produced (the theme bootstrap, the analytics
// loader and the small page scripts Astro inlines), so no other inline script runs.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi;
const DATA_SCRIPT = /\btype=["']?application\/(ld\+)?json/i;
// An on* attribute inside a tag. Code in attribute values has its quotes escaped, so it does not match.
const INLINE_HANDLER = /<[a-z][^>]*\son[a-z]+=["']/i;

export const hashInlineScripts = async (dist: string) => {
  const hashes = new Set<string>();
  for await (const file of new Glob("**/*.html").scan(dist)) {
    const html = readFileSync(join(dist, file), "utf8");
    if (INLINE_HANDLER.test(html.replace(INLINE_SCRIPT, ""))) {
      throw new Error(`csp: ${file} has an inline event handler, which a hashed script-src blocks`);
    }
    for (const [, attributes, body] of html.matchAll(INLINE_SCRIPT)) {
      if (DATA_SCRIPT.test(attributes ?? "")) continue;
      hashes.add(`'sha256-${createHash("sha256").update(body ?? "").digest("base64")}'`);
    }
  }

  const headersFile = join(dist, "_headers");
  const headers = readFileSync(headersFile, "utf8");
  const marker = /(script-src 'self') 'unsafe-inline'/;
  if (!marker.test(headers)) throw new Error("csp: no script-src 'self' 'unsafe-inline' in _headers to replace");
  const sources = [...hashes].sort().join(" ");
  writeFileSync(headersFile, headers.replace(marker, (_, start) => `${start} ${sources}`));
  return hashes.size;
};
