import { npm } from "./npm";
import { MODULES, SITE } from "./site";

const list = new Intl.ListFormat("en-GB", { type: "conjunction" });

const namesOf = (needs: (value?: string) => boolean) =>
  list.format(MODULES.filter((module) => needs(module.needs)).map((module) => `\`${module.name}\``));

const needsRedis = namesOf((needs) => needs === "Redis");
const mayUseRedis = namesOf((needs) => Boolean(needs?.startsWith("Redis") && needs.includes("or nothing")));

const provenanceNote = () => {
  if (npm.provenance) return ` v${SITE.version} was published with npm provenance.`;

  return "";
};

// Answers use two bits of Markdown: `code` and [text](url).
const ANSWERS = [
  {
    question: "Can I use just one module?",
    answer:
      "Yes. Each module is its own import path, such as `semola/queue`, and an app bundles only the modules it imports. [Start with one](/docs/getting-started#import) and add others when you need them.",
  },
  {
    question: "Does it work with Zod?",
    answer:
      "Yes. Validation takes [`semola/schema`](/docs/schema) or any Standard Schema library, such as Zod, Valibot or ArkType. OpenAPI output needs a schema that also implements Standard JSON Schema, as `semola/schema`, Zod 4 and ArkType do.",
  },
  {
    question: "Do I need Bun?",
    answer:
      "No. Semola is built for Bun and also [runs on Node](/docs/getting-started#on-node): `serve()` needs Node 22.3 or later, and the ORM and its CLI need Node 22.18 or later. On Node, the Redis modules take ioredis, node-redis or Valkey GLIDE through `semola/redis`.",
  },
  {
    question: "What does it install?",
    answer: `One package with no runtime dependencies. Modules that need a service use the one you already run: Redis for ${needsRedis} (${mayUseRedis} can use it too), and SQLite or Postgres for the [ORM](/modules/orm).`,
  },
  {
    question: "Is it ready for production?",
    answer: `Semola is pre-1.0, at v${SITE.version}. Stable versions go to npm's \`latest\` tag, with [release notes](${SITE.releases}) on GitHub.${provenanceNote()} Pin the version and read the notes before you upgrade.`,
  },
  {
    question: "Is it free?",
    answer: `Yes. Semola is MIT licensed, and the [source](${SITE.repo}) is on GitHub.`,
  },
];

const LINK = /\[([^\]]+)\]\(([^)]+)\)/g;
const CODE = /`([^`]+)`/g;

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const toHtml = (text: string) => escapeHtml(text).replace(LINK, '<a href="$2">$1</a>').replace(CODE, "<code>$1</code>");

const toPlainText = (text: string) => text.replace(LINK, "$1").replace(CODE, "$1");

export const FAQ = ANSWERS.map((item) => ({ question: item.question, html: toHtml(item.answer) }));

export const FAQ_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: ANSWERS.map((item) => ({
    "@type": "Question",
    name: item.question,
    acceptedAnswer: { "@type": "Answer", text: toPlainText(item.answer) },
  })),
};
