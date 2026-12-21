import { getEntry } from "astro:content";
import type { APIRoute } from "astro";
import { markdownOf } from "../lib/docs";

export const GET: APIRoute = async () =>
  new Response(markdownOf((await getEntry("docs", "index"))!), { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
