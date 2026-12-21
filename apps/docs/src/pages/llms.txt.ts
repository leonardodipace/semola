import { getCollection } from "astro:content";
import type { APIRoute } from "astro";
import { docOrder } from "../lib/docs";
import { MODULES, SITE } from "../lib/site";

type DocData = { description?: string } | undefined;

// The quickstart and the introduction are site pages with their own summary;
// a module page uses the module's summary, anything else its frontmatter.
const describe = (slug: string, data: DocData) => {
  if (slug === "getting-started") return "Install Semola, then run a first route, job, workflow or query.";
  if (slug === "index") return "What Semola is and which module to start with.";
  const module = MODULES.find((item) => item.name === slug);
  if (module) return module.summary;
  return data?.description;
};

// https://llmstxt.org: a short, link-first summary for language models.
export const GET: APIRoute = async () => {
  const docs = new Map((await getCollection("docs")).map((doc) => [doc.id, doc.data]));
  const reference = (await docOrder())
    .map((link) => {
      const description = describe(link.slug, docs.get(link.slug));
      // The quickstart is a site page, not a library doc, so it has no Markdown twin.
      let href = `${link.href}.md`;
      if (link.slug === "getting-started") href = link.href;
      let line = `- [${link.title}](${SITE.url}${href})`;
      if (description) line += `: ${description}`;
      return line;
    })
    .join("\n");

  const modules = MODULES.map(
    (module) => `- [\`semola/${module.name}\`](${SITE.url}/modules/${module.name}): ${module.summary}${module.needs ? ` Needs ${module.needs}.` : ""}`,
  ).join("\n");

  const text = `# Semola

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
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
