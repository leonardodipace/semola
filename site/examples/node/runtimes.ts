// Runs on Node (22.18+ type stripping). Exercises the modules the site says run on Node.
import { DatabaseSync } from "node:sqlite";
import { Redis } from "ioredis";
import pg from "pg";
import { Api } from "semola/api";
import { Cache } from "semola/cache";
import { Cron } from "semola/cron";
import { mightThrowSync } from "semola/errors";
import { I18n } from "semola/i18n";
import { eq, Policy } from "semola/policy";
import { PubSub } from "semola/pubsub";
import { createOrm, defineTable, fromNodeSqlite, fromPg, string, uuid } from "semola/orm";
import { Queue } from "semola/queue";
import { fromIoredis } from "semola/redis";
import { object, parse, string as text } from "semola/schema";
import { defineWorkflow } from "semola/workflow";

const runtime = `node ${process.versions.node}`;
const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
const databaseUrl = process.env.POSTGRES_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";

const api = new Api();
api.defineRoute({
  path: "/ping/:name",
  method: "GET",
  request: { params: object({ name: text() }) },
  response: { 200: object({ pong: text() }) },
  handler: (c) => c.json(200, { pong: c.req.params.name }),
});
const server = await api.serve(0);
const res = await fetch(new URL("/ping/node", server.url));
console.log(`${runtime}  semola/api       ${res.status} ${await res.text()}`);
await server.stop();

const notes = defineTable({
  sqlName: "notes",
  columns: { id: uuid("id").primaryKey().notNull(), body: string("body").notNull() },
});
const sqlite = new DatabaseSync(":memory:");
sqlite.exec("CREATE TABLE notes (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL)");
const db = createOrm({ client: fromNodeSqlite(sqlite), tables: { notes } });
await db.notes.create({ data: { id: "n_1", body: "hello" } });
const rows = await db.notes.findMany({});
console.log(`${runtime}  semola/orm       ${rows.length} row via node:sqlite`);

const pool = new pg.Pool({ connectionString: databaseUrl });
const table = `notes_node_${Date.now()}`;
await pool.query(`CREATE TABLE ${table} (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL)`);
const pgNotes = defineTable({
  sqlName: table,
  columns: { id: uuid("id").primaryKey().notNull(), body: string("body").notNull() },
});
const pgDb = createOrm({ client: fromPg(pool), tables: { notes: pgNotes } });
await pgDb.notes.create({ data: { id: "n_1", body: "hello" } });
const pgRows = await pgDb.notes.findMany({});
await pool.query(`DROP TABLE ${table}`);
await pool.end();
console.log(`${runtime}  semola/orm       ${pgRows.length} row via pg (Postgres)`);

const connection = new Redis(redisUrl);
const redis = fromIoredis(connection);
const suffix = Date.now();

const done = Promise.withResolvers<void>();
const queue = new Queue<{ n: number }>({
  name: `node-check-${suffix}`,
  redis,
  handler: async () => done.resolve(),
});
await queue.enqueue({ n: 1 });
await done.promise;
await queue.stop();
console.log(`${runtime}  semola/queue     job handled via ioredis`);

const workflow = defineWorkflow<{ a: number }, { b: number }>({
  name: `node-check-${suffix}`,
  redis,
  handler: async ({ input, step }) => {
    const doubled = await step("double", async () => input.a * 2);
    return { b: doubled + 1 };
  },
});
const run = await workflow.startSync({ a: 20 });
await workflow.stop();
console.log(`${runtime}  semola/workflow  ${run.status} ${JSON.stringify(run.result)}`);

const cache = new Cache<{ plan: string }>({ redis, prefix: `node-check-${suffix}`, ttl: 10_000 });
await cache.set("u_1", { plan: "pro" });
console.log(`${runtime}  semola/cache     ${JSON.stringify(await cache.get("u_1"))} via ioredis`);

const subscriberConnection = new Redis(redisUrl);
const events = new PubSub<{ n: number }>({
  channel: `node-check-${suffix}`,
  publisher: redis,
  subscriber: fromIoredis(subscriberConnection),
});
const heard = Promise.withResolvers<number>();
await events.subscribe((message) => heard.resolve(message.n));
await events.publish({ n: 7 });
console.log(`${runtime}  semola/pubsub    received ${await heard.promise} via ioredis`);
await events.unsubscribe();
subscriberConnection.disconnect();

const nightly = new Cron({ name: "node-check", schedule: "0 3 * * *", handler: () => {} });
console.log(`${runtime}  semola/cron      next run at ${nightly.next()?.getHours()}:00 local`);

const rules = new Policy<{ role: string }>();
rules.allow({ action: "read", conditions: { role: eq("admin") } });
const [, parsed] = mightThrowSync(() => parse(object({ n: text() }), { n: "ok" }));
const i18n = new I18n({ defaultLocale: "en", locales: { en: { hi: "Hi {name:string}" } } });
console.log(`${runtime}  schema, errors, policy, i18n  ${parsed?.n} ${rules.can("read", { role: "admin" }).allowed} ${i18n.translate("hi", { name: "Node" })}`);

connection.disconnect();
process.exit(0);
