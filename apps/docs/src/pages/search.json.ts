import type { APIRoute } from "astro";
import { getCollection, render } from "astro:content";
import { displayDescription, displayTitle, docGroups, hrefOf } from "../lib/docs";
import { pageOf } from "../lib/modules";
import { MODULES } from "../lib/site";

type Entry = { t: string; u: string; s: string; x: string };

const plain = (markdown: string) =>
  markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*>#|]/g, " ")
    // Emphasis underscores only, so identifiers like REDIS_URL stay searchable.
    .replace(/(^|[^\w])_+|_+(?=[^\w]|$)/g, "$1 ")
    .replace(/-{3,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// The text under each ## or ### heading, ignoring heading-like lines in code fences.
const sections = (markdown: string) => {
  const parts: string[] = [];
  let fence: string | null = null;
  for (const line of markdown.replace(/\r/g, "").split("\n")) {
    const fenceMark = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fenceMark && fence === null) {
      fence = fenceMark;
    } else if (fenceMark && fence !== null && fenceMark[0] === fence[0] && fenceMark.length >= fence.length && line.trim() === fenceMark) {
      fence = null;
      if (parts.length > 0) parts[parts.length - 1] += `${line}\n`;
      continue;
    }
    if (fence === null && !fenceMark && /^#{2,3} .+$/.test(line)) {
      parts.push("");
      continue;
    }
    if (parts.length > 0) parts[parts.length - 1] += `${line}\n`;
  }
  return parts;
};

// Module highlight titles are HTML; the index needs their text.
const plainText = (html: string) => {
  let text = html;
  let previous: string;
  do {
    previous = text;
    text = text.replace(/<[^>]*>/g, "");
  } while (text !== previous);
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">");
};

const pages: Entry[] = [
  { t: "Home", u: "/", s: "Semola", x: "TypeScript backend toolkit with zero runtime dependencies. Typed routes, OpenAPI, queue, workflow, ORM." },
  { t: "Get started", u: "/docs/getting-started", s: "Docs", x: "Install Semola and pick a starting point: an HTTP route, a background job, a durable workflow or a database table. Quickstart." },
  { t: "Modules", u: "/modules", s: "Semola", x: "Every subpath export, its size and what it needs." },
  { t: "Why Semola", u: "/why", s: "Semola", x: "Install footprint compared with Hono, Zod, BullMQ, Drizzle and Inngest. Bundle size per module. One type system across modules. Adopting one module at a time." },
  { t: "Install footprint", u: "/why#footprint", s: "Why Semola", x: "Packages and megabytes added by npm install, measured. Dependencies supply chain." },
  { t: "Bundle size per module", u: "/why#bundles", s: "Why Semola", x: "Minified and gzipped size of each module bundled alone." },
  { t: "One type system across modules", u: "/why#types", s: "Why Semola", x: "Where each type comes from: the route schema types validation, handlers, OpenAPI and the client." },
  { t: "Adopt one module at a time", u: "/why#adopt", s: "Why Semola", x: "Start with one module next to your current stack and keep the clients you already run." },
  { t: "Manifesto", u: "/manifesto", s: "Semola", x: "Manifesto. Why Semola is one package: no dependencies, fewer places that describe your data, source small enough to read." },
  { t: "Changelog", u: "/changelog", s: "Semola", x: "Releases, versions, new features, improvements and fixes, RSS." },
];

export const GET: APIRoute = async () => {
  const entries: Entry[] = [...pages];

  for (const module of MODULES) {
    const page = pageOf(module.name);
    const highlights = page.highlights.map((item) => plainText(item.title)).join(", ");
    entries.push({ t: `semola/${module.name}`, u: module.page, s: "Modules", x: `${module.summary} ${highlights}.` });
  }

  const groupOf = new Map(docGroups().flatMap((group) => group.links.map((link) => [link.slug, group.title] as const)));
  for (const doc of await getCollection("docs")) {
    const url = hrefOf(doc.id);
    const section = groupOf.get(doc.id) ?? "Docs";
    entries.push({ t: displayTitle(doc.data.title), u: url, s: `Docs · ${section}`, x: `${displayDescription(doc.data.description)} ${plain(doc.body ?? "").slice(0, 400)}` });

    const { headings } = await render(doc);
    const parts = sections(doc.body ?? "");
    const sectionHeadings = headings.filter((heading) => heading.depth === 2 || heading.depth === 3);
    // A Markdown shape the section scanner reads differently from Astro would pair text
    // with the wrong heading. Index the page without its sections instead of failing the
    // build over a docs edit.
    if (parts.length !== sectionHeadings.length) {
      console.warn(`search.json: docs/${doc.id}.md has ${parts.length} sections but ${sectionHeadings.length} headings. Its sections are left out of search.`);
      continue;
    }
    sectionHeadings.forEach((heading, index) => {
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
