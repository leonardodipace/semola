// Replaces 'unsafe-inline' in the script-src of dist/_headers with the hash of
// every inline script the build produced (the theme bootstrap, the analytics
// loader and the small page scripts Astro inlines), so no other inline script runs.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi;
const DATA_SCRIPT = /\btype=["']?application\/(ld\+)?json/i;
// A whole script element, a tag with an on* attribute, or a javascript: URL (a hashed script-src blocks both). Code in attribute values has its
// quotes escaped, so it does not match. Scripts come first so code inside them is skipped.
const SCRIPT_OR_HANDLER =
  /<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>|<[a-z][^>]*\son[a-z]+=["']|<[a-z][^>]*\s(?:href|src|action|formaction)=["']?\s*javascript:/gi;
const hasInlineHandler = (html: string) => {
  for (const [match] of html.matchAll(SCRIPT_OR_HANDLER)) {
    if (!/^<script\b/i.test(match)) return true;
    // A script start tag can carry a handler too, such as onload.
    if (/^<script\b[^>]*\son[a-z]+=["']/i.test(match)) return true;
  }
  return false;
};

export const hashInlineScripts = async (dist: string) => {
  const hashes = new Set<string>();
  for await (const file of new Glob("**/*.html").scan(dist)) {
    const html = readFileSync(join(dist, file), "utf8");
    if (hasInlineHandler(html)) {
      throw new Error(`csp: ${file} has an inline event handler or javascript: URL, which a hashed script-src blocks`);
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
  const updated = headers.replace(marker, (_, start) => `${start} ${sources}`);
  // Cloudflare drops a _headers line over 2,000 characters, so fail the build before that.
  const longest = Math.max(...updated.split("\n").map((line) => line.length));
  if (longest > 2000) {
    throw new Error(`csp: a _headers line is ${longest} characters with ${hashes.size} script hashes; Cloudflare allows 2000. Move inline scripts to files.`);
  }
  writeFileSync(headersFile, updated);
  return hashes.size;
};
