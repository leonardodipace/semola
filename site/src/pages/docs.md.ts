import type { APIRoute } from "astro";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const GET: APIRoute = () =>
  new Response(readFileSync(join(process.cwd(), "..", "docs", "index.md"), "utf8"), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
