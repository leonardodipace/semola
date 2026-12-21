import { type CollectionEntry, getCollection } from "astro:content";
import meta from "../../../../docs/meta.json";
import { SITE } from "./site";

type DocLink = { slug: string; href: string; title: string };
type DocGroup = { title: string; links: DocLink[] };

const GROUP_SEPARATOR = /^---(?<title>.+)---$/;
const DOC_LINK = /\]\(\/docs\/([a-z0-9-]+)(#[^)]*)?\)/g;
const ROOT_LINK = /\]\((\/[^/)][^)]*)\)/g;
// Indented (inside a list item), ``` or ~~~, closed by the same marker.
const CODE_FENCE = /^[ \t]*(`{3,}|~{3,})[\s\S]*?^[ \t]*\1/gm;

// The reference docs are shared with the repository, so the site fixes their titles here.
const TITLE_FIXES: Record<string, string> = { Otel: "OTel", Cli: "CLI", Api: "API", Orm: "ORM" };

export const displayTitle = (title: string) => TITLE_FIXES[title] ?? title;

export const displayDescription = (text: string) => text.replace(" - ", ": ");

const hrefOf = (slug: string) => {
  if (slug === "index") return "/docs";

  return `/docs/${slug}`;
};

// Get started is a site page with no Markdown twin.
export const twinUrlOf = (slug: string) => {
  const url = `${SITE.url}${hrefOf(slug)}`;
  if (slug === "getting-started") return url;

  return `${url}.md`;
};

export const docGroups = async () => {
  const entries = await getCollection("docs");
  const titles = new Map(entries.map((entry) => [entry.id, displayTitle(entry.data.title)]));
  titles.set("index", "Introduction").set("getting-started", "Get started");

  const groups: DocGroup[] = [];

  for (const page of meta.pages) {
    const groupTitle = page.match(GROUP_SEPARATOR)?.groups?.title;
    if (groupTitle) {
      groups.push({ title: groupTitle, links: [] });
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
  if (unlisted.length > 0) throw new Error(`docs/meta.json does not list: ${unlisted.join(", ")}`);

  return groups;
};

export const docOrder = async () => (await docGroups()).flatMap((group) => group.links);

// A reader of a .md file or llms-full.txt can only follow absolute links, and reference pages link to their Markdown twins.
const absoluteLinks = (prose: string) => {
  const withTwins = prose.replace(DOC_LINK, (_, slug: string, hash = "") => `](${twinUrlOf(slug)}${hash})`);

  return withTwins.replace(ROOT_LINK, (_, path: string) => `](${SITE.url}${path})`);
};

// Only the prose between fenced code blocks is rewritten; code stays as written.
const twinLinks = (markdown: string) => {
  let output = "";
  let proseStart = 0;

  for (const fence of markdown.matchAll(CODE_FENCE)) {
    output += absoluteLinks(markdown.slice(proseStart, fence.index)) + fence[0];
    proseStart = fence.index + fence[0].length;
  }

  return output + absoluteLinks(markdown.slice(proseStart));
};

export const markdownOf = (entry: CollectionEntry<"docs">) =>
  `# ${displayTitle(entry.data.title)}\n\n> ${displayDescription(entry.data.description)}\n\n${twinLinks(entry.body ?? "").trim()}\n`;
