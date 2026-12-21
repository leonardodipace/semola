import { type CollectionEntry, getCollection } from "astro:content";
import meta from "../../../../docs/meta.json";
import { SITE } from "./site";

type DocLink = { slug: string; href: string; title: string };
type DocGroup = { title: string; links: DocLink[] };

// The reference docs are shared with the repository; these fix how their
// frontmatter reads on the site without editing the files.
const TITLE_FIXES: Record<string, string> = { Otel: "OTel", Cli: "CLI", Api: "API", Orm: "ORM" };
export const displayTitle = (title: string) => TITLE_FIXES[title] ?? title;
export const displayDescription = (text: string) => text.replace(" - ", ": ");

const hrefOf = (slug: string) => (slug === "index" ? "/docs" : `/docs/${slug}`);

/** Sidebar groups, in the order the library's docs/meta.json declares. */
export const docGroups = async () => {
  const titles = new Map((await getCollection("docs")).map((entry) => [entry.id, displayTitle(entry.data.title)]));
  titles.set("index", "Introduction").set("getting-started", "Get started");
  const groups: DocGroup[] = [];
  for (const page of meta.pages) {
    const separator = page.match(/^---(.+)---$/);
    if (separator) {
      groups.push({ title: separator[1]!, links: [] });
      continue;
    }
    const group = groups.at(-1);
    const title = titles.get(page);
    if (!group) throw new Error(`docs/meta.json: "${page}" comes before the first ---Group--- separator`);
    if (!title) throw new Error(`docs/meta.json: "${page}" has no docs/${page}.md`);
    group.links.push({ slug: page, href: hrefOf(page), title });
  }
  const listed = new Set(meta.pages);
  const unlisted = [...titles.keys()].filter((slug) => !listed.has(slug));
  if (unlisted.length) throw new Error(`docs/meta.json does not list: ${unlisted.join(", ")}`);
  return groups;
};

export const docOrder = async () => (await docGroups()).flatMap((group) => group.links);

// Links between reference pages become absolute links to their Markdown twins, which
// is what a reader of a .md file or llms-full.txt can follow. Get started has no twin.
const twinLinks = (markdown: string) =>
  markdown.replace(
    /\]\(\/docs\/([a-z0-9-]+)(#[^)]*)?\)/g,
    (_, slug: string, hash = "") => `](${SITE.url}/docs/${slug}${slug === "getting-started" ? "" : ".md"}${hash})`,
  );

/** A reference page as Markdown: the frontmatter becomes a title and a summary line. */
export const markdownOf = (entry: CollectionEntry<"docs">) =>
  `# ${displayTitle(entry.data.title)}\n\n> ${displayDescription(entry.data.description)}\n\n${twinLinks(entry.body ?? "").trim()}\n`;
