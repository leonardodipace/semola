import artifacts from "../data/artifacts.json";
import bundles from "../data/bundles.json";
import footprint from "../data/footprint.json";
import transcripts from "../data/transcripts.json";
import { npm } from "./npm";

const REPO = "https://github.com/leonardodipace/semola";

export const SITE = {
  url: "https://semo.la",
  description:
    "A TypeScript backend toolkit with zero runtime dependencies: typed routes with OpenAPI, Redis queues, durable workflows and a SQL ORM in one package.",
  repo: REPO,
  npm: "https://www.npmjs.com/package/semola",
  releases: `${REPO}/releases`,
  // The repository has no LICENSE file; package.json declares MIT, so link that.
  license: `${REPO}/blob/main/package.json`,
  version: npm.version,
  /** The GitHub release notes for the pinned version. */
  releaseNotes: `${REPO}/releases/tag/v${npm.version}`,
};

export const NAV = [
  { href: "/modules", label: "Modules" },
  { href: "/why", label: "Why Semola" },
  { href: "/docs", label: "Docs" },
];

type ModuleInfo = {
  name: string;
  group: "HTTP and jobs" | "Data and auth" | "Utilities";
  summary: string;
  page: string;
  needs?: string;
};

const MODULE_LIST: Omit<ModuleInfo, "page">[] = [
  { name: "api", group: "HTTP and jobs", summary: "Typed routes, validation, OpenAPI 3.1 and a client inferred from the routes themselves." },
  { name: "queue", group: "HTTP and jobs", needs: "Redis", summary: "Background jobs with retries, backoff, timeouts and reclaim from dead workers." },
  { name: "workflow", group: "HTTP and jobs", needs: "Redis", summary: "Multi-step work with durable steps, sleeps and compensation when it fails." },
  {
    name: "pubsub",
    group: "HTTP and jobs",
    needs: "Redis, or nothing in memory mode",
    summary: "Typed messages on a channel, over Redis or in memory for one process and tests.",
  },
  {
    name: "cron",
    group: "HTTP and jobs",
    needs: "Redis for CronDistributed, or nothing",
    summary: "Cron schedules in your process, through the OS scheduler on Bun, or once per tick across replicas.",
  },
  { name: "redis", group: "HTTP and jobs", summary: "Adapters that let ioredis, node-redis and standalone Valkey GLIDE drive every Redis module." },
  { name: "orm", group: "Data and auth", needs: "SQLite or Postgres", summary: "Tables in TypeScript, typed queries and generated SQL migrations." },
  { name: "cache", group: "Data and auth", needs: "Redis", summary: "Typed values in Redis with a TTL and a key prefix." },
  { name: "policy", group: "Data and auth", summary: "Allow and forbid rules over plain objects. Forbid always wins." },
  { name: "i18n", group: "Data and auth", summary: "Translations whose keys and parameters the compiler checks." },
  { name: "schema", group: "Data and auth", summary: "Standard Schema validators that also emit JSON Schema." },
  { name: "errors", group: "Utilities", summary: "Error-first tuples for code that throws or rejects." },
  { name: "logging", group: "Utilities", summary: "Prefixed loggers to the console or to rotating files." },
  { name: "otel", group: "Utilities", summary: "OTLP traces, metrics and logs over HTTP, without the OpenTelemetry SDK." },
  { name: "cli", group: "Utilities", summary: "Commands, arguments and flags validated by a schema." },
  { name: "prompts", group: "Utilities", summary: "Text, password, confirm and select prompts for the terminal." },
  { name: "extra", group: "Utilities", summary: "Retries with full-jitter backoff." },
];

/** Every module has a page at /modules/<name>. */
export const MODULES: ModuleInfo[] = MODULE_LIST.map((module) => ({ ...module, page: `/modules/${module.name}` }));

export const GROUPS = ["HTTP and jobs", "Data and auth", "Utilities"] as const;

export const bundleOf = (name: string) => {
  const entry = bundles.modules.find((module) => module.name === `semola/${name}`);
  if (!entry) throw new Error(`No bundle size for semola/${name}`);
  return entry;
};

export const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
export const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 2 : 0)} MB`;

export const formatDate = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

// Numbers recorded against another release fail the build: bump the pin, then run `bun run record`.
for (const [file, data] of Object.entries({ artifacts, bundles, footprint, transcripts })) {
  if (data.semola !== npm.version) throw new Error(`src/data/${file}.json was recorded with semola ${data.semola}, the site pins ${npm.version}`);
}

// The module list is written by hand for its copy, so check it against the
// published package: a new or removed subpath export fails the build.
{
  const { readFileSync } = await import("node:fs");
  const { fromSite } = await import("./paths");
  const pkg = JSON.parse(readFileSync(fromSite("node_modules", "semola", "package.json"), "utf8")) as {
    exports: Record<string, unknown>;
    dependencies?: Record<string, string>;
    license?: string;
  };
  if (pkg.license !== "MIT") throw new Error(`semola is now licensed ${pkg.license}. Update the copy.`);
  // The site says the dependencies field is empty. Fail the build if it is not.
  const deps = Object.keys(pkg.dependencies ?? {});
  if (deps.length > 0) throw new Error(`semola now has runtime dependencies (${deps.join(", ")}). Update the copy.`);
  const exported = Object.keys(pkg.exports)
    .filter((key) => key.startsWith("./") && key !== "./package.json")
    .map((key) => key.slice(2))
    .sort();
  const listed = MODULES.map((module) => module.name).sort();
  if (exported.join() !== listed.join()) {
    throw new Error(`MODULES is out of date. Package exports: ${exported.join(", ")}. Listed: ${listed.join(", ")}.`);
  }
}

const NUMBER_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
  "twenty",
];
/** A count as a word, capitalized for the start of a sentence or a title. */
export const countWord = (count: number, capital = false) => {
  const word = NUMBER_WORDS[count] ?? String(count);
  return capital ? word[0]!.toUpperCase() + word.slice(1) : word;
};
export const MODULE_COUNT_WORD = countWord(MODULES.length);
export const MODULE_COUNT_TITLE = countWord(MODULES.length, true);

const stack = (id: string) => {
  const found = footprint.stacks.find((item) => item.id === id);
  if (!found) throw new Error(`No footprint stack ${id}`);
  return found;
};
/** The install footprints compared on the site, from src/data/footprint.json. */
export const STACKS = {
  semola: stack("semola"),
  semolaNode: stack("semola-node"),
  assembled: stack("assembled"),
  lean: stack("assembled-no-workflow"),
};
