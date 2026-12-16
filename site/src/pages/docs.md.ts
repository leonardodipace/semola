import type { APIRoute } from "astro";
import { readFileSync } from "node:fs";
import { fromRepo } from "../lib/paths";

export const GET: APIRoute = () =>
  new Response(readFileSync(fromRepo("docs", "index.md"), "utf8"), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
