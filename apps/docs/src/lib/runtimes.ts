// What each module talks to instead of a runtime. RuntimeMatrix renders it on home.
// Every entry is documented in ../../docs (api.md, orm.md, redis.md).
export type RuntimeInterface = {
  title: string;
  modules: string[];
  text: string;
  /** Bun's own first, marked native. */
  targets: { name: string; native?: boolean }[];
};

export const RUNTIME_INTERFACES: RuntimeInterface[] = [
  {
    title: "HTTP",
    modules: ["api"],
    text: "A web-standard fetch handler. serve() uses Bun.serve on Bun and node:http on Node.",
    targets: [{ name: "Bun.serve", native: true }, { name: "Node 22.3+" }, { name: "Deno" }, { name: "Cloudflare Workers" }],
  },
  {
    title: "SQL",
    modules: ["orm"],
    text: "SQLite and Postgres through the client you already use.",
    targets: [{ name: "Bun.SQL", native: true }, { name: "node:sqlite" }, { name: "pg" }, { name: "postgres.js" }],
  },
  {
    title: "Redis",
    modules: ["queue", "workflow", "cache", "pubsub", "cron"],
    text: "Redis or Valkey, with adapters from semola/redis.",
    targets: [{ name: "Bun.RedisClient", native: true }, { name: "ioredis" }, { name: "node-redis" }, { name: "Valkey GLIDE" }],
  },
];
