import { afterAll, expect, spyOn, test } from "bun:test";

const waitFor = async (check: () => boolean, timeoutMs = 10_000) => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await Bun.sleep(10);
  }
};

// Samples with fixed queue names or execution ids clear the previous run's keys first.
const clearKeys = async (pattern: string) => {
  const { redis } = await import("./redis-client.js");
  const keys = await redis.send("KEYS", [pattern]);
  if (Array.isArray(keys) && keys.length > 0) await redis.send("DEL", keys as string[]);
};

const stops: Array<() => unknown> = [];
afterAll(async () => {
  for (const stop of stops) await stop();
});

test("queue retries a failing job, then delivers it", async () => {
  await clearKeys("queue:welcome-emails*");
  const { delivered, emails } = await import("./queue.js");
  stops.push(() => emails.stop());
  await waitFor(() => delivered.length === 1);
  expect(delivered).toEqual(["ada@example.com"]);
});

test("workflow fails with the registered error and undoes both steps", async () => {
  await clearKeys("workflow:checkout*");
  const { CardDeclinedError, checkout, ledger, run } = await import("./workflow.js");
  stops.push(() => checkout.stop());
  expect(run.status).toBe("failed");
  expect(run.error).toBeInstanceOf(CardDeclinedError);
  expect(ledger).toEqual(["reserve declined-42", "charge declined-42", "refund declined-42", "release declined-42"]);
});

test("cache stores typed values", async () => {
  const { profile } = await import("./cache.js");
  expect(profile).toEqual({ name: "Ada", plan: "pro" });
});

test("pubsub delivers a typed message", async () => {
  const { received, unsubscribe } = await import("./pubsub.js");
  await waitFor(() => received.length === 1);
  await unsubscribe();
  expect(received).toEqual(["o_42 shipped"]);
});

test("cron accepts the schedule and computes the next run", async () => {
  const { sweep } = await import("./cron.js");
  stops.push(() => sweep.stop());
  const next = sweep.next();
  expect(next).toBeInstanceOf(Date);
  expect((next as Date).getMinutes() % 15).toBe(0);
});

test("policy forbid wins over allow", async () => {
  const { decision } = await import("./policy.js");
  expect(decision.allowed).toBe(false);
  expect(decision.reason).toBe("Paid invoices are immutable");
});

test("i18n translates nested keys with parameters", async () => {
  const { line } = await import("./i18n.js");
  expect(line).toBe("Hai 3 articoli");
});

test("schema reports issues and emits JSON Schema", async () => {
  const { jsonSchema, result } = await import("./schema.js");
  expect(result.success).toBe(false);
  expect(jsonSchema).toMatchObject({ type: "object", required: ["email", "name"] });
});

test("errors: mightThrow turns failures into tuples", async () => {
  const { loadConfig } = await import("./errors.js");
  expect(await loadConfig("./does-not-exist.json")).toEqual({ port: 3000 });
});

test("logging writes prefixed lines", async () => {
  const info = spyOn(console, "info").mockImplementation(() => {});
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await import("./logging.js");
    expect(String(info.mock.calls[0])).toContain("invoice sent");
    expect(String(warn.mock.calls[0])).toContain("payment retry scheduled");
  } finally {
    info.mockRestore();
    warn.mockRestore();
  }
});

test("otel runs disabled without a collector", async () => {
  const { otel } = await import("./otel.js");
  await otel.shutdown();
});

test("cli validates and coerces options", async () => {
  const { program, seen } = await import("./cli.js");
  await program.parse(["reindex", "invoices", "--batch", "500", "--dry-run"]);
  expect(seen).toEqual(["invoices 500 true"]);
});

// select() and confirm() need a terminal, so this only loads the sample; prompts-runtime.ts runs prompts for real.
test("prompts sample loads", async () => {
  const { askDeploy } = await import("./prompts.js");
  expect(askDeploy).toBeFunction();
});

test("extra retries until the call succeeds", async () => {
  const { outcome } = await import("./extra.js");
  expect(outcome.ok).toBe(true);
});

test("redis adapter wraps ioredis for any Redis module", async () => {
  const { sessions } = await import("./redis.js");
  await sessions.set("s_1", { userId: "u_1" });
  expect(await sessions.get("s_1")).toEqual({ userId: "u_1" });
});

test("api middleware: 401 without a valid token, typed userId with one", async () => {
  const { api } = await import("./api-middleware.js");
  const denied = await api.fetch(new Request("http://test/me"));
  expect(denied.status).toBe(401);
  const forged = await api.fetch(new Request("http://test/me", { headers: { authorization: "Bearer u_7" } }));
  expect(forged.status).toBe(401);
  const allowed = await api.fetch(new Request("http://test/me", { headers: { authorization: "Bearer token_ada" } }));
  expect(await allowed.json()).toEqual({ userId: "u_1" });
});

test("api default export is a fetch handler, and onError hides thrown errors", async () => {
  const runtime = await import("./api-runtime.js");
  expect(typeof runtime.default.fetch).toBe("function");
  const error = spyOn(console, "error").mockImplementation(() => {});
  const res = await Promise.resolve(runtime.handle(new Request("http://test/boom"))).finally(() => error.mockRestore());
  expect(res.status).toBe(500);
  expect(await res.text()).toBe('{"message":"Internal server error"}');
});

test("orm: relations, filters, ordering, and a transaction", async () => {
  process.env.DATABASE_URL = ":memory:";
  const { applyMigrations } = await import("semola/orm");
  const { db, run } = await import("./orm-queries.js");
  await applyMigrations({ migrationsDir: `${import.meta.dir}/blog/migrations`, db });
  const popular = await run();
  expect(popular.map((post) => post.title)).toEqual(["Notes on the engine"]);
  expect(popular[0]?.author?.name).toBe("Ada");
  const renamed = await db.authors.findFirst({ where: { name: "Ada Lovelace" } });
  expect(renamed).not.toBeNull();
});

test("workflow sleep: first step runs, then the execution waits", async () => {
  // Each run starts a new 12-day sleep; remove the ones earlier runs left.
  await clearKeys("workflow:trial-reminders*");
  const { executionId, sent, trial } = await import("./workflow-sleep.js");
  stops.push(() => trial.stop());
  await waitFor(() => sent.length === 1);
  const execution = await trial.get(executionId);
  expect(sent).toEqual(["ada@example.com welcome"]);
  expect(["pending", "running"]).toContain(execution.status);
});

test("queue aborts a job that runs past its timeout", async () => {
  const { aborted, gaveUp, thumbnails } = await import("./queue-timeout.js");
  stops.push(() => thumbnails.stop());
  await thumbnails.enqueue({ url: "https://example.com/large.png" });
  for (let i = 0; i < 100 && gaveUp.length === 0; i++) await Bun.sleep(50);
  expect(aborted).toEqual(["https://example.com/large.png"]);
  expect(gaveUp).toHaveLength(1);
  expect(gaveUp[0]).toStartWith("https://example.com/large.png");
});

test("orm on Postgres through Bun.SQL", async () => {
  const { createOrm, defineTable, string, uuid } = await import("semola/orm");
  const sql = new Bun.SQL(process.env.POSTGRES_URL ?? "postgres://postgres:postgres@localhost:5432/postgres");
  const table = `notes_bun_${Date.now()}`;
  await sql.unsafe(`CREATE TABLE ${table} (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL)`);
  try {
    const notes = defineTable({
      sqlName: table,
      columns: { id: uuid("id").primaryKey().notNull(), body: string("body").notNull() },
    });
    const db = createOrm({ client: sql, tables: { notes } });
    await db.notes.create({ data: { id: "n_1", body: "hello" } });
    expect(await db.notes.findMany({})).toEqual([{ id: "n_1", body: "hello" }]);
  } finally {
    await sql.unsafe(`DROP TABLE ${table}`);
    await sql.close();
  }
});

test("policy conditions combine, and forbid still wins", async () => {
  const { archived, promoted, sponsored } = await import("./policy-conditions.js");
  expect(promoted.allowed).toBe(true);
  expect(sponsored).toEqual({ allowed: false, reason: "Sponsored posts never reach the home page" });
  expect(archived.allowed).toBe(false);
});

test("cache TTL depends on the value", async () => {
  const { redis } = await import("./redis-client.js");
  await import("./cache-ttl.js");
  const admin = Number(await redis.send("PTTL", ["session:s_admin"]));
  const member = Number(await redis.send("PTTL", ["session:s_member"]));
  expect(admin).toBeGreaterThan(3_500_000);
  expect(admin).toBeLessThanOrEqual(3_600_000);
  expect(member).toBeGreaterThan(80_000_000);
});

test("i18n falls back to the default locale per key", async () => {
  const { due, welcome } = await import("./i18n-fallback.js");
  expect(welcome).toBe("Bentornato, Ada");
  expect(due).toBe("2 invoices are due");
});

test("logging routes each level to the providers that want it", async () => {
  const { alerts } = await import("./logging-providers.js");
  expect(alerts.alerts).toEqual(["error: charge failed after 3 attempts"]);
});

test("cli runs a nested command with an alias", async () => {
  const { ran } = await import("./cli-nested.js");
  expect(ran).toEqual(["migrate to=0042 dryRun=true"]);
});

test("prompts run on a scripted runtime", async () => {
  const { name, port } = await import("./prompts-runtime.js");
  expect(name).toBe("billing-api");
  expect(port).toBe(8080);
});

test("extra retries a timeout but not a declined card", async () => {
  const { attempts, CardDeclinedError, charge, paid } = await import("./extra-errors.js");
  expect(paid).toEqual({ ok: true, result: { id: "ch_2", amount: 4900 } });
  expect(attempts).toEqual([1]);
  await expect(charge(50_000)).rejects.toBeInstanceOf(CardDeclinedError);
  expect(attempts).toEqual([1]);
});

test("redis accepts any client with send()", async () => {
  const { commands } = await import("./redis-custom.js");
  expect(commands.get("SET")).toBe(1);
  expect(commands.get("GET")).toBe(1);
});
