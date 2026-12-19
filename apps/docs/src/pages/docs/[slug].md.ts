import type { APIRoute, GetStaticPaths } from "astro";
import { readFileSync } from "node:fs";
import { docOrder } from "../../lib/docs";
import { fromRepo } from "../../lib/paths";

// Raw Markdown for each reference page, for tools and language models.
export const getStaticPaths: GetStaticPaths = () =>
  docOrder()
    .filter((link) => link.slug !== "index" && link.slug !== "getting-started")
    .map((link) => ({ params: { slug: link.slug } }));

export const GET: APIRoute = ({ params }) => {
  const slug = params.slug ?? "";
  const markdown = readFileSync(fromRepo("docs", `${slug}.md`), "utf8");
  return new Response(markdown, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
};
