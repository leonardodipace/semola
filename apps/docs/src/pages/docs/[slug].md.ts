import type { APIRoute, GetStaticPaths } from "astro";
import { type CollectionEntry, getCollection } from "astro:content";
import { markdownOf } from "../../lib/docs";

// Each reference page as Markdown, for tools and language models.
export const getStaticPaths: GetStaticPaths = async () =>
  (await getCollection("docs")).filter((entry) => entry.id !== "index").map((entry) => ({ params: { slug: entry.id }, props: { entry } }));

export const GET: APIRoute<{ entry: CollectionEntry<"docs"> }> = ({ props }) =>
  new Response(markdownOf(props.entry), { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
