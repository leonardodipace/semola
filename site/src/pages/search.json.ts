import type { APIRoute } from "astro";
import { getCollection, render } from "astro:content";
import { displayDescription, displayTitle, docGroups } from "../lib/docs";
import { pageOf } from "../lib/modules";
import { MODULES } from "../lib/site";

type Entry = { t: string; u: string; s: string; x: string };

const plain = (markdown: string) =>
  markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_>#|]/g, " ")
    .replace(/-{3,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const pages: Entry[] = [
  { t: "Home", u: "/", s: "Semola", x: "TypeScript backend toolkit with zero runtime dependencies. Typed routes, OpenAPI, queue, workflow, ORM." },
  { t: "Get started", u: "/docs/getting-started", s: "Docs", x: "Install Semola and pick a starting point: an HTTP route, a background job, a durable workflow or a database table. Quickstart." },
  { t: "Modules", u: "/modules", s: "Semola", x: "Every subpath export, its size and what it needs." },
  { t: "Why Semola", u: "/why", s: "Semola", x: "Install footprint compared with Hono, Zod, BullMQ, Drizzle and Inngest. Bundle size per module. Trade-offs and alternatives." },
  { t: "Install footprint", u: "/why#footprint", s: "Why Semola", x: "Packages and megabytes added by npm install, measured. Dependencies supply chain." },
  { t: "Bundle size per module", u: "/why#bundles", s: "Why Semola", x: "Minified and gzipped size of each module bundled alone." },
  { t: "When not to use Semola", u: "/why#trade-offs", s: "Why Semola", x: "Trade-offs. Pick the assembled stack when you need an ecosystem, MySQL or a dedicated orchestrator." },
  { t: "Manifesto", u: "/manifesto", s: "Semola", x: "Manifesto. Why Semola is one package: no dependencies, fewer places that describe your data, source small enough to read." },
  { t: "Changelog", u: "/changelog", s: "Semola", x: "Releases, versions, what changed, breaking changes, upgrade notes, RSS." },
];

export const GET: APIRoute = async () => {
  const entries: Entry[] = [...pages];

  for (const module of MODULES) {
    const page = pageOf(module.name);
    const plainText = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    const highlights = page.highlights.map((item) => plainText(item.title)).join(", ");
    entries.push({ t: `semola/${module.name}`, u: module.page, s: "Modules", x: `${module.summary} ${highlights}.` });
  }

  const groupOf = new Map(docGroups().flatMap((group) => group.links.map((link) => [link.slug, group.title] as const)));
  for (const doc of await getCollection("docs")) {
    const url = doc.id === "index" ? "/docs" : `/docs/${doc.id}`;
    const section = groupOf.get(doc.id) ?? "Docs";
    entries.push({ t: displayTitle(doc.data.title), u: url, s: `Docs · ${section}`, x: `${displayDescription(doc.data.description)} ${plain(doc.body ?? "").slice(0, 400)}` });

    const { headings } = await render(doc);
    const parts = (doc.body ?? "").replace(/\r/g, "").split(/^#{2,3} .+$/m).slice(1);
    headings
      .filter((heading) => heading.depth === 2 || heading.depth === 3)
      .forEach((heading, index) => {
        entries.push({
          t: heading.text,
          u: `${url}#${heading.slug}`,
          s: `${displayTitle(doc.data.title)} reference`,
          x: plain(parts[index] ?? "").slice(0, 280),
        });
      });
  }

  return new Response(JSON.stringify(entries), { headers: { "Content-Type": "application/json" } });
};
