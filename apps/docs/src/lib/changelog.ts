// Release-note entries come from PR titles. Shared by /changelog and its RSS feed.

export const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Names that keep their capital in a sentence-cased title.
const KEEP = new Set([
  "Semola",
  "Bun",
  "Node",
  "Deno",
  "Redis",
  "Valkey",
  "Postgres",
  "PostgreSQL",
  "Sqlite",
  "SQLite",
  "Mysql",
  "MySQL",
  "Zod",
  "Valibot",
  "Arktype",
  "ArkType",
  "Hono",
  "Elysia",
  "Fastify",
  "Drizzle",
  "Prisma",
  "Kysely",
  "Typescript",
  "TypeScript",
  "Javascript",
  "JavaScript",
  "Docker",
  "Github",
  "GitHub",
  "Cloudflare",
  "Swagger",
  "Opentelemetry",
  "OpenTelemetry",
]);

// A PR title in Title Case reads as a heading among sentence-case entries. Lower every
// capitalized word after the first, hyphenated compounds included ("Policy-Based"),
// and keep acronyms, names with inner capitals (OpenAPI) and the names above.
// Titles the rule cannot fix without catching proper names such as "Standard Schema".
const FIXED = new Map<string, string>([["String builder for Cron Job Expressions", "String builder for cron job expressions"]]);

export const sentenceCase = (text: string) => {
  const fixed = FIXED.get(text);
  if (fixed) return fixed;
  const words = text.split(" ").filter((word) => /^[A-Za-z]/.test(word));
  if (words.length < 3 || !words.every((word) => /^[A-Z]/.test(word))) return text;
  return text.replace(/(?<=\s)[A-Z][a-z]+(?:-[A-Z][a-z]+)*(?=[\s,.]|$)/g, (word) => (KEEP.has(word) ? word : word.toLowerCase()));
};

// The entry as HTML: escaped, sentence-cased, with `backticks` set as inline code.
export const entryHtml = (text: string) =>
  escapeHtml(sentenceCase(text)).replace(/`([^`]+)`/g, "<code>$1</code>");

// Entry types shown on /changelog and in the feed. The release data sorts each PR title
// into added, changed or fixed. "Implement X" titles land in changed, but name a new API,
// unless they are a v2 rewrite of something that existed. Nothing in the data marks a
// change as breaking, so no entry is labeled that way.
export const ENTRY_TYPES = [
  { id: "new", label: "New", text: "A module, option or API that did not exist before." },
  { id: "improved", label: "Improved", text: "A change to how an existing module or API works." },
  { id: "fixed", label: "Fixed", text: "A bug fix." },
] as const;

export type EntryType = (typeof ENTRY_TYPES)[number]["id"];

const NAMES_NEW_API = /^(implement|expose)\b/i;
const REWRITE = /\bv2\b/i;

export const entryType = (entry: { kind: string; text: string }): EntryType => {
  if (entry.kind === "fixed") return "fixed";
  if (entry.kind === "added") return "new";
  if (NAMES_NEW_API.test(entry.text) && !REWRITE.test(entry.text)) return "new";
  return "improved";
};

// A release's entries grouped by type, in the order of ENTRY_TYPES, empty groups left out.
export const groupEntries = <Entry extends { kind: string; text: string }>(entries: Entry[]) =>
  ENTRY_TYPES.map((type) => ({ ...type, entries: entries.filter((entry) => entryType(entry) === type.id) })).filter(
    (group) => group.entries.length > 0,
  );
