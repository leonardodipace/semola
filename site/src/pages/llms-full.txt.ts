import type { APIRoute } from "astro";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { docOrder } from "../lib/docs";
import { SITE } from "../lib/site";

// Every reference page in one file, in sidebar order, for language models.
export const GET: APIRoute = () => {
  const pages = docOrder()
    .map((link) => join(process.cwd(), "..", "docs", `${link.slug}.md`))
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file, "utf8").trim());
  const text = `# Semola\n\n> ${SITE.description}\n\n${pages.join("\n\n---\n\n")}\n`;
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
