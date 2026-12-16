import type { APIRoute } from "astro";
import { getEntry } from "astro:content";
import { displayDescription, displayTitle, docOrder } from "../lib/docs";
import { sample } from "../lib/samples";
import { SITE } from "../lib/site";
import { STARTERS } from "../lib/starters";

// Quickstart copy only uses <code>: it becomes Markdown backticks. Any other tag fails the build.
const plain = (html: string) => {
  const text = html.replace(/<\/?code>/g, "`");
  if (text.includes("<")) throw new Error(`llms-full: unexpected markup in quickstart text: ${html}`);
  return text;
};

// /docs/getting-started is a site page, not a Markdown file: print its quickstarts.
const gettingStarted = () => {
  const parts = ["# Get started", "Install with `bun add semola` (npm, pnpm and yarn work too), then pick a starting point."];
  for (const starter of STARTERS) {
    parts.push(`## ${starter.label} (${starter.modules})`);
    parts.push(plain(starter.lead));
    parts.push(`\`\`\`ts\n${sample(`start/${starter.file}`, starter.region)}\n\`\`\``);
    parts.push(plain(starter.run));
  }
  return parts.join("\n\n");
};

// A reference page as Markdown: the frontmatter becomes a title and a summary line,
// so "---" in this file only ever separates pages.
const page = async (slug: string) => {
  if (slug === "getting-started") return gettingStarted();
  const entry = await getEntry("docs", slug);
  if (!entry?.body) throw new Error(`llms-full: no docs/${slug}.md in the docs collection`);
  return `# ${displayTitle(entry.data.title)}\n\n> ${displayDescription(entry.data.description)}\n\n${entry.body.trim()}`;
};

// Every reference page in one file, in sidebar order, for language models.
export const GET: APIRoute = async () => {
  const pages = await Promise.all(docOrder().map((link) => page(link.slug)));
  const text = `# Semola\n\n> ${SITE.description}\n\n${pages.join("\n\n---\n\n")}\n`;
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
