import { readFileSync } from "node:fs";
import { join } from "node:path";

type MetaFile = { title: string; pages: string[] };

export type DocLink = { slug: string; href: string; title: string };
export type DocGroup = { title: string; links: DocLink[] };

const meta: MetaFile = JSON.parse(readFileSync(join(process.cwd(), "..", "docs", "meta.json"), "utf8"));

const titleOf = (slug: string) => {
  if (slug === "getting-started") return "Get started";
  if (slug === "index") return "Introduction";
  const source = readFileSync(join(process.cwd(), "..", "docs", `${slug}.md`), "utf8");
  return displayTitle(source.match(/^title:\s*(.+)$/m)?.[1]?.trim() ?? slug);
};

export const hrefOf = (slug: string) => (slug === "index" ? "/docs" : `/docs/${slug}`);

/** Sidebar groups, in the order the library's docs/meta.json declares. */
export const docGroups = () => {
  const groups: DocGroup[] = [];
  for (const page of meta.pages) {
    const separator = page.match(/^---(.+)---$/);
    if (separator) {
      groups.push({ title: separator[1]!, links: [] });
      continue;
    }
    const group = groups.at(-1);
    if (!group) throw new Error(`docs/meta.json: "${page}" comes before the first ---Group--- separator`);
    group.links.push({ slug: page, href: hrefOf(page), title: titleOf(page) });
  }
  return groups;
};

export const docOrder = () => docGroups().flatMap((group) => group.links);

export const neighbors = (slug: string) => {
  const order = docOrder();
  const index = order.findIndex((link) => link.slug === slug);
  if (index === -1) return { prev: undefined, next: undefined };
  return { prev: order[index - 1], next: order[index + 1] };
};

// The reference docs are shared with the repository; these fix how their
// frontmatter reads on the site without editing the files.
const TITLE_FIXES: Record<string, string> = { Otel: "OTel", Cli: "CLI", Api: "API", Orm: "ORM" };
export const displayTitle = (title: string) => TITLE_FIXES[title] ?? title;
export const displayDescription = (text: string) => text.replace(/ - /g, ": ");
