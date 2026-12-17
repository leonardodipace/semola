// Serves dist/ the way Cloudflare static assets does: /why -> why.html,
// /docs -> docs.html, /docs/ -> redirect to /docs, the rules in _redirects, unknown paths -> 404.html with
// status 404, gzip for text, the cache headers from public/_headers for hashed
// assets and the CSP postbuild wrote. _headers and _redirects are never served.
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve as resolvePath, sep } from "node:path";
import { gzipSync } from "node:zlib";

const dist = resolvePath(process.env.DIST ?? join(import.meta.dir, "..", "dist"));
const hashed = join(dist, "_astro") + sep;
const TEXT = new Set([".html", ".css", ".js", ".json", ".xml", ".txt", ".md", ".svg", ".webmanifest"]);

const decode = (pathname: string) => {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
};

// Cloudflare reads these as configuration and does not serve them.
const CONFIG_FILES = new Set(["_headers", "_redirects"]);

const resolve = (pathname: string) => {
  const decoded = decode(pathname);
  if (decoded === null) return null;
  const clean = decoded.replace(/\/+$/, "") || "/";
  // A file such as /docs/orm.md is only found without a trailing slash, as on Cloudflare.
  const exact = clean === decoded ? [clean.slice(1)] : [];
  const candidates = clean === "/" ? ["index.html"] : [...exact, `${clean.slice(1)}.html`, `${clean.slice(1)}/index.html`];
  for (const candidate of candidates) {
    const file = join(dist, candidate);
    // Never serve anything outside dist, such as /..%2f..%2fetc%2fpasswd.
    if (!file.startsWith(dist + sep)) continue;
    if (CONFIG_FILES.has(candidate)) continue;
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
};

// The Content-Security-Policy postbuild wrote, so pages run under the same rules as on Cloudflare.
const readCsp = () => {
  const file = join(dist, "_headers");
  if (!existsSync(file)) return null;
  return readFileSync(file, "utf8").match(/Content-Security-Policy: (.+)/)?.[1]?.trim() ?? null;
};
const csp = readCsp();

// _redirects rules: "from to status", where a ":name" segment or a trailing "*" in
// "from" fills the same ":name" or ":splat" in "to".
type Redirect = { pattern: RegExp; names: string[]; to: string; status: number };
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const readRedirects = (): Redirect[] => {
  const file = join(dist, "_redirects");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [from = "", to = "", status = "302"] = line.split(/\s+/);
      const names: string[] = [];
      const source = from
        .split("/")
        .map((segment) => {
          if (segment.startsWith(":")) {
            names.push(segment.slice(1));
            return "([^/]+)";
          }
          if (segment === "*") {
            names.push("splat");
            return "(.*)";
          }
          return escapeRegExp(segment);
        })
        .join("/");
      return { pattern: new RegExp(`^${source}$`), names, to, status: Number(status) };
    });
};
const redirects = readRedirects();

const redirectFor = (pathname: string) => {
  for (const rule of redirects) {
    const match = pathname.match(rule.pattern);
    if (!match) continue;
    let target = rule.to;
    rule.names.forEach((name, index) => {
      target = target.replaceAll(`:${name}`, match[index + 1] ?? "");
    });
    return { target, status: rule.status };
  }
  return null;
};

const respond = async (request: Request, file: string, status = 200) => {
  const blob = Bun.file(file);
  const headers = new Headers({ "content-type": blob.type });
  if (csp && extname(file) === ".html") headers.set("content-security-policy", csp);
  if (file.startsWith(hashed)) headers.set("cache-control", "public, max-age=31536000, immutable");
  if (TEXT.has(extname(file)) && request.headers.get("accept-encoding")?.includes("gzip")) {
    headers.set("content-encoding", "gzip");
    headers.set("vary", "accept-encoding");
    return new Response(gzipSync(new Uint8Array(await blob.arrayBuffer())), { status, headers });
  }
  return new Response(blob, { status, headers });
};

export const serve = (port = 4321) =>
  Bun.serve({
    port,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/404.html") return respond(request, join(dist, "404.html"), 404);
      if (url.pathname.endsWith(".html")) {
        // Collapse leading slashes so //host/x.html cannot redirect to another host.
        const path = `/${url.pathname.replace(/^\/+/, "").replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "")}`;
        return Response.redirect(new URL(path + url.search, url.origin).href, 307);
      }
      // auto-trailing-slash: a page that is a file (docs.html) lives at /docs, so /docs/ redirects there.
      const bare = url.pathname.replace(/\/+$/, "");
      const decodedBare = decode(bare);
      if (decodedBare === null) return respond(request, join(dist, "404.html"), 404);
      if (bare && bare !== url.pathname && !bare.startsWith("//") && existsSync(join(dist, `${decodedBare.slice(1)}.html`))) {
        return Response.redirect(new URL(bare + url.search, url.origin).href, 307);
      }
      const redirect = redirectFor(url.pathname);
      if (redirect) {
        const target = new URL(redirect.target, url.origin);
        if (!target.search) target.search = url.search;
        return Response.redirect(target.href, redirect.status);
      }
      const file = resolve(url.pathname);
      if (file) return respond(request, file);
      return respond(request, join(dist, "404.html"), 404);
    },
  });

if (import.meta.main) {
  const server = serve(Number(process.env.PORT ?? 4321));
  console.log(`Serving dist at ${server.url}`);
}
