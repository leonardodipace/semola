import { getCollection, getEntry } from "astro:content";
import { docOrder, markdownOf, twinUrlOf } from "./docs";
import { sample } from "./samples";
import { MODULES, type ModuleInfo, SITE } from "./site";
import { STARTERS } from "./starters";

type DocData = { description?: string } | undefined;

// The quickstart and the introduction are site pages with their own summary.
const describe = (slug: string, data: DocData) => {
  if (slug === "getting-started") return "Install Semola, then run a first route, job, workflow or query.";
  if (slug === "index") return "What Semola is and which module to start with.";

  const module = MODULES.find((item) => item.name === slug);
  if (module) return module.summary;

  return data?.description;
};

const moduleLine = (module: ModuleInfo) => {
  const line = `- [\`semola/${module.name}\`](${SITE.url}/modules/${module.name}): ${module.summary}`;
  if (!module.needs) return line;

  return `${line} Needs ${module.needs}.`;
};

// https://llmstxt.org: a short, link-first summary for language models.
export const llmsText = async () => {
  const docs = new Map((await getCollection("docs")).map((doc) => [doc.id, doc.data]));
  const reference = (await docOrder())
    .map((link) => {
      const line = `- [${link.title}](${twinUrlOf(link.slug)})`;
      const description = describe(link.slug, docs.get(link.slug));
      if (!description) return line;

      return `${line}: ${description}`;
    })
    .join("\n");

  const modules = MODULES.map(moduleLine).join("\n");

  return `# Semola

> ${SITE.description}

Semola is one npm package (\`semola\`) with no runtime dependencies. Install it with \`bun add semola\` or \`npm install semola\`. Each module is a subpath export, for example \`import { Queue } from "semola/queue"\`, so an app bundles only the modules it imports. The modules share one set of types: a route schema validates the request, types the handler, feeds the OpenAPI document and types the client.

Semola is built for Bun and also runs on Node: \`serve()\` needs Node 22.3 or later, and the ORM and its CLI need Node 22.18 or later. Redis modules work with \`Bun.RedisClient\`, and with ioredis, node-redis or Valkey GLIDE through \`semola/redis\`. The ORM supports SQLite and Postgres. Validation uses \`semola/schema\` or any Standard Schema library, such as Zod, Valibot or ArkType.

## Modules

${modules}

## Docs

${reference}

## Optional

- [Why Semola](${SITE.url}/why): one package instead of a dependency tree, where each type comes from and one import path per module.
- [Releases](${SITE.releases}): new features, improvements and fixes in each release.
- [Source](${SITE.repo}): the repository on GitHub.
`;
};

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
    const code = sample(`start/${starter.file}`, starter.region);
    parts.push(`## ${starter.label} (${starter.modules})`, plain(starter.lead), `\`\`\`ts\n${code}\n\`\`\``, plain(starter.run));
  }

  return parts.join("\n\n");
};

// A reference page as Markdown, so "---" in llms-full.txt only ever separates pages.
const page = async (slug: string) => {
  if (slug === "getting-started") return gettingStarted();

  const entry = await getEntry("docs", slug);
  if (!entry) throw new Error(`llms-full: no docs/${slug}.md in the docs collection`);

  return markdownOf(entry).trim();
};

// Every reference page in one file, in sidebar order, for language models.
export const llmsFullText = async () => {
  const pages = await Promise.all((await docOrder()).map((link) => page(link.slug)));

  return `# Semola\n\n> ${SITE.description}\n\n${pages.join("\n\n---\n\n")}\n`;
};
