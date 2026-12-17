// Replaces 'unsafe-inline' in the script-src of dist/_headers with the hash of
// every inline script the build produced (the theme bootstrap, the analytics
// loader and the small page scripts Astro inlines), so no other inline script runs.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// A comment (skipped: the browser never runs what is in it), a whole script element
// (only its start tag is read, so code inside it is not taken for markup) or a start tag.
// Attribute values may be quoted or not; quoted ones can hold any text, including ">".
const ELEMENT =
  /<!--[\s\S]*?-->|<script\b(?:"[^"]*"|'[^']*'|[^>"'])*>[\s\S]*?<\/script\b[^>]*>|<[a-z][a-z0-9-]*(?:"[^"]*"|'[^']*'|[^>"'])*>/gi;
// Browsers start a new attribute after whitespace, a quote that closed a value, or "/".
const ATTRIBUTE = /(?<=[\s"'/])([^\s=>"'/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>"']+))?/g;
const NAMED_REFERENCES: Record<string, string> = { colon: ":", tab: "\t", newline: "\n", amp: "&", lpar: "(", rpar: ")" };

// The value as the browser reads it: character references decoded, then tabs, newlines and
// other control characters dropped, as URL parsing does, so "java&#x09;script:" is caught.
const urlValue = (raw: string) =>
  unquote(raw)
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_, decimal: string) => String.fromCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_REFERENCES[name.toLowerCase()] ?? match)
    .replace(/[\u0000-\u0020]/g, "")
    .toLowerCase();
const URL_ATTRIBUTES = new Set(["href", "src", "action", "formaction", "xlink:href"]);

const startTag = (element: string) => element.match(/^<[a-z][a-z0-9-]*(?:"[^"]*"|'[^']*'|[^>"'])*>/i)?.[0] ?? "";
const attributesOf = (tag: string) =>
  [...tag.matchAll(ATTRIBUTE)].map(([, name, value]) => ({ name: (name ?? "").toLowerCase(), value: value ?? "" }));
const unquote = (value: string) => value.replace(/^["']|["']$/g, "");

// A URL that runs code: javascript: and vbscript:, and data: unless it is an image
// (the site inlines small PNGs, which an <img> displays and never runs).
const isScriptUrl = (value: string) => {
  if (value.startsWith("javascript:") || value.startsWith("vbscript:")) return true;
  return value.startsWith("data:") && !value.startsWith("data:image/");
};

// An on* attribute or a URL that runs code: a hashed script-src blocks both.
const blockedAttribute = (tag: string) => {
  for (const { name, value: rawValue } of attributesOf(tag)) {
    if (name.startsWith("on")) return name;
    const value = urlValue(rawValue);
    if (URL_ATTRIBUTES.has(name) && isScriptUrl(value)) return `${name}=${value.slice(0, value.indexOf(":") + 1)}`;
  }
  return null;
};

const inlineHandler = (html: string) => {
  for (const [element] of html.matchAll(ELEMENT)) {
    if (element.startsWith("<!--")) continue;
    const blocked = blockedAttribute(startTag(element));
    if (blocked) return blocked;
  }
  return null;
};

// The body of every script the browser runs inline: no src attribute and not a JSON data block.
// Start tags are read with the same quote-aware patterns as above, so a ">" or "src=" inside
// an attribute value does not change where the body starts or whether the script counts.
const inlineScriptBodies = (html: string) => {
  const bodies: string[] = [];
  for (const [element] of html.matchAll(ELEMENT)) {
    if (!/^<script\b/i.test(element)) continue;
    const tag = startTag(element);
    const attributes = attributesOf(tag);
    if (attributes.some((attribute) => attribute.name === "src")) continue;
    const type = attributes.find((attribute) => attribute.name === "type");
    if (type && /^application\/(ld\+)?json$/i.test(unquote(type.value).trim())) continue;
    bodies.push(element.slice(tag.length, element.search(/<\/script\b[^>]*>$/i)));
  }
  return bodies;
};

export const hashInlineScripts = async (dist: string) => {
  const hashes = new Set<string>();
  for await (const file of new Glob("**/*.html").scan(dist)) {
    const html = readFileSync(join(dist, file), "utf8");
    const blocked = inlineHandler(html);
    if (blocked) {
      throw new Error(`csp: ${file} has ${blocked}, which a hashed script-src blocks. Every on* attribute counts as an event handler; rename a non-handler attribute that starts with "on".`);
    }
    for (const body of inlineScriptBodies(html)) {
      hashes.add(`'sha256-${createHash("sha256").update(body).digest("base64")}'`);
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
