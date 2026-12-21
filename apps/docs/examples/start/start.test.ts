// The Get Started page's four quickstarts. Each file runs as a script, so
// importing it runs it; the tests check what it prints.
import { afterAll, afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";

let log: Mock<typeof console.log>;
beforeEach(() => {
  log = spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => log.mockRestore());

const asText = (arg: unknown) => {
  if (typeof arg === "string") return arg;

  return JSON.stringify(arg);
};

const printed = () => log.mock.calls.map((args) => args.map(asText).join(" "));

const waitFor = async (check: () => boolean, timeoutMs = 10_000) => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await Bun.sleep(10);
  }
};

const stops: Array<() => unknown> = [];
afterAll(async () => {
  for (const stop of stops) await stop();
});

test("api: serves the route and the typed client calls it", async () => {
  process.env.PORT = "0";
  const { server } = await import("./api.js");
  delete process.env.PORT;
  stops.push(() => server.stop(true));
  expect(printed()).toContain("Hello, Ada");
  const res = await fetch(new URL("/hello/Ada", server.url));
  expect(await res.json()).toEqual({ message: "Hello, Ada" });
  expect((await fetch(new URL("/hello/", server.url))).status).not.toBe(200);
});

test("queue: a worker picks up the enqueued job", async () => {
  // A job an earlier or aborted run left behind would print the same line; start clean.
  const cleaner = new Bun.RedisClient("redis://localhost:6379");
  const keys = await cleaner.send("KEYS", ["queue:signup-emails*"]);
  if (Array.isArray(keys) && keys.length > 0) await cleaner.send("DEL", keys as string[]);
  cleaner.close();
  const { emails, redis } = await import("./jobs.js");
  stops.push(async () => {
    await emails.stop();
    redis.close();
  });
  await waitFor(() => printed().includes("Sending a welcome email to ada@example.com"));
});

test("workflow: runs both steps and completes with the result", async () => {
  const { run } = await import("./workflow.js");
  expect(run.status).toBe("completed");
  expect(run.result?.accountId).toMatch(/^[0-9a-f-]{36}$/);
  expect(printed()).toContain("Welcome, ada@example.com");
  expect(printed()).toContain(`completed ${JSON.stringify(run.result)}`);
});

test("orm: creates rows in SQLite and filters them", async () => {
  const { db, open } = await import("./db.js");
  expect(open.map((todo) => todo.title)).toEqual(["Define a table"]);
  expect(open[0]?.done).toBe(false);
  expect(await db.todos.findMany({ where: { done: true } })).toHaveLength(1);
});
