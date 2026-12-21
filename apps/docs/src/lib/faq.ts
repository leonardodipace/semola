import { npm } from "./npm";
import { MODULES, SITE } from "./site";

const list = new Intl.ListFormat("en-GB", { type: "conjunction" });

const namesOf = (needs: (value?: string) => boolean) =>
  list.format(MODULES.filter((module) => needs(module.needs)).map((module) => `<code>${module.name}</code>`));

const needsRedis = namesOf((needs) => needs === "Redis");
const mayUseRedis = namesOf((needs) => Boolean(needs?.startsWith("Redis") && needs.includes("or nothing")));

const provenanceNote = () => {
  if (npm.provenance) return ` v${SITE.version} was published with npm provenance.`;

  return "";
};

// Answers are HTML with <code> and links only; the FAQ structured data gets them as plain text.
export const FAQ = [
  {
    question: "Can I use just one module?",
    answer: `Yes. Each module is its own import path, such as <code>semola/queue</code>, and an app bundles only the modules it imports. <a href="/docs/getting-started#import">Start with one</a> and add others when you need them.`,
  },
  {
    question: "Does it work with Zod?",
    answer: `Yes. Validation takes <a href="/docs/schema"><code>semola/schema</code></a> or any Standard Schema library, such as Zod, Valibot or ArkType. OpenAPI output needs a schema that also implements Standard JSON Schema, as <code>semola/schema</code>, Zod 4 and ArkType do.`,
  },
  {
    question: "Do I need Bun?",
    answer: `No. Semola is built for Bun and also <a href="/docs/getting-started#on-node">runs on Node</a>: <code>serve()</code> needs Node 22.3 or later, and the ORM and its CLI need Node 22.18 or later. On Node, the Redis modules take ioredis, node-redis or Valkey GLIDE through <code>semola/redis</code>.`,
  },
  {
    question: "What does it install?",
    answer: `One package with no runtime dependencies. Modules that need a service use the one you already run: Redis for ${needsRedis} (${mayUseRedis} can use it too), and SQLite or Postgres for the <a href="/modules/orm">ORM</a>.`,
  },
  {
    question: "Is it ready for production?",
    answer: `Semola is pre-1.0, at v${SITE.version}. Stable versions go to npm's <code>latest</code> tag, with <a href="${SITE.releases}">release notes</a> on GitHub.${provenanceNote()} Pin the version and read the notes before you upgrade.`,
  },
  {
    question: "Is it free?",
    answer: `Yes. Semola is MIT licensed, and the <a href="${SITE.repo}">source</a> is on GitHub.`,
  },
];

const plainText = (html: string) => html.replace(/<[^>]+>/g, "");

export const FAQ_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map((item) => ({
    "@type": "Question",
    name: item.question,
    acceptedAnswer: { "@type": "Answer", text: plainText(item.answer) },
  })),
};
