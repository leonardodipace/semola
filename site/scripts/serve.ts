// Serves dist/ the way Cloudflare static assets does: /why -> why.html,
// /docs -> docs.html, unknown paths -> 404.html with status 404, gzip for
// text, and the cache headers from public/_headers for hashed assets.
import { existsSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { gzipSync } from "node:zlib";

const dist = process.env.DIST ?? join(import.meta.dir, "..", "dist");
const TEXT = new Set([".html", ".css", ".js", ".json", ".xml", ".txt", ".md", ".svg", ".webmanifest"]);

const resolve = (pathname: string) => {
  const clean = decodeURIComponent(pathname).replace(/\/+$/, "") || "/";
  const candidates = clean === "/" ? ["index.html"] : [clean.slice(1), `${clean.slice(1)}.html`, `${clean.slice(1)}/index.html`];
  for (const candidate of candidates) {
    const file = join(dist, candidate);
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
};

const respond = async (request: Request, file: string, status = 200) => {
  const blob = Bun.file(file);
  const headers = new Headers({ "content-type": blob.type });
  if (file.includes(`${join("dist", "_astro")}`)) headers.set("cache-control", "public, max-age=31536000, immutable");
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
      if (url.pathname.endsWith(".html") && url.pathname !== "/404.html") {
        return Response.redirect(new URL(url.pathname.replace(/(index)?\.html$/, ""), url).href, 307);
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
