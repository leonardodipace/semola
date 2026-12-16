// Replaces 'unsafe-inline' in the script-src of dist/_headers with the hash of
// every inline script the build produced (the theme bootstrap, the analytics
// loader and the small page scripts Astro inlines), so no other inline script runs.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi;
const DATA_SCRIPT = /\btype=["']?application\/(ld\+)?json/i;
// A whole script element (skipped, so code inside it is not read as markup) or a start tag.
// Attribute values may be quoted or not; quoted ones can hold any text, including ">".
const ELEMENT = /<script\b(?:"[^"]*"|'[^']*'|[^>"'])*>[\s\S]*?<\/script\b[^>]*>|<[a-z][a-z0-9-]*(?:"[^"]*"|'[^']*'|[^>"'])*>/gi;
const ATTRIBUTE = /\s([^\s=>"'/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>"']+))?/g;
const URL_ATTRIBUTES = new Set(["href", "src", "action", "formaction", "xlink:href"]);

const startTag = (element: string) => element.match(/^<[a-z][a-z0-9-]*(?:"[^"]*"|'[^']*'|[^>"'])*>/i)?.[0] ?? "";

// A URL that runs code: javascript: and vbscript:, and data: unless it is an image
// (the site inlines small PNGs, which an <img> displays and never runs).
const isScriptUrl = (value: string) => {
  if (value.startsWith("javascript:") || value.startsWith("vbscript:")) return true;
  return value.startsWith("data:") && !value.startsWith("data:image/");
};

// An on* attribute or a URL that runs code: a hashed script-src blocks both.
const blockedAttribute = (tag: string) => {
  for (const [, rawName, rawValue] of tag.matchAll(ATTRIBUTE)) {
    const name = (rawName ?? "").toLowerCase();
    if (name.startsWith("on")) return name;
    const value = (rawValue ?? "").replace(/^["']|["']$/g, "").trim().toLowerCase();
    if (URL_ATTRIBUTES.has(name) && isScriptUrl(value)) return `${name}=${value.slice(0, value.indexOf(":") + 1)}`;
  }
  return null;
};

const inlineHandler = (html: string) => {
  for (const [element] of html.matchAll(ELEMENT)) {
    const blocked = blockedAttribute(startTag(element));
    if (blocked) return blocked;
  }
  return null;
};

export const hashInlineScripts = async (dist: string) => {
  const hashes = new Set<string>();
  for await (const file of new Glob("**/*.html").scan(dist)) {
    const html = readFileSync(join(dist, file), "utf8");
    const blocked = inlineHandler(html);
    if (blocked) {
      throw new Error(`csp: ${file} has ${blocked}, which a hashed script-src blocks`);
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
