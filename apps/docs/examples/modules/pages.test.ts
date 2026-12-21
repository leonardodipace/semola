import { expect, spyOn, test } from "bun:test";

// Second samples on the module pages. modules.test.ts covers the first ones.

test("pubsub memory transport delivers in process", async () => {
  const { delivered } = await import("./pubsub-memory.js");
  expect(delivered).toEqual(["u_1: Welcome aboard"]);
});

test("cron distributed computes the next tick", async () => {
  const { report } = await import("./cron-distributed.js");
  expect(report.next()).toBeInstanceOf(Date);
  expect(report.getExpression()).toBe("0 0 * * *");
  report.stop();
});

test("errors: ok and err return narrowed tuples", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const { findUser } = await import("./errors-results.js").finally(() => log.mockRestore());
  expect(findUser("u_1")).toEqual([null, { id: "u_1", email: "ada@example.com" }]);
  const [error] = findUser("u_2");
  expect(error?.type).toBe("NotFoundError");
});

test("schema objects validate semola/api routes", async () => {
  const { api } = await import("./schema-api.js");
  const res = await api.fetch(new Request("http://test/users/u_1"));
  expect(await res.json()).toEqual({ id: "u_1", email: "ada@example.com" });
});

test("otel propagation forwards traceparent", async () => {
  process.env.OTEL_ENABLED = "1";
  const { handle, otel } = await import("./otel-propagation.js");
  const seen: Headers[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Headers(init?.headers));
    return new Response("ok");
  }) as typeof fetch;
  const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
  await Promise.resolve(handle(new Request("http://test/charge", { headers: { traceparent } }))).finally(() => {
    globalThis.fetch = realFetch;
    delete process.env.OTEL_ENABLED;
  });
  expect(seen[0]?.get("traceparent")).toStartWith("00-0af7651916cd43dd8448eb211c80319c-");
  await otel.shutdown().catch(() => {});
});
