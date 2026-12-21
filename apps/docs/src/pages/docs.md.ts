import { getEntry } from "astro:content";
import type { APIRoute } from "astro";
import { markdownOf } from "../lib/docs";

export const GET: APIRoute = async () => {
  const entry = await getEntry("docs", "index");
  if (!entry) throw new Error("docs.md: no docs/index.md in the docs collection");

  return new Response(markdownOf(entry), { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
};
