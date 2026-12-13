import { afterEach, describe, expect, test } from "bun:test";
import { z } from "zod";
import { Api } from "./api.js";
import { Middleware } from "./middleware.js";
import type { ApiServer } from "./types.js";

// Global server reference for cleanup
let server: ApiServer | undefined;

afterEach(async () => {
  await server?.stop(true);
  server = undefined;
});

describe("Api Core", () => {
  test("should dispatch via api.fetch without server", async () => {
    const api = new Api();

    api.defineRoute({
      path: "/users/:id",
      method: "GET",
      request: { params: z.object({ id: z.string() }) },
      handler: (c) => c.json(200, { userId: c.req.params.id }),
    });

    const res = await api.fetch(new Request("http://localhost/users/abc"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ userId: "abc" });
  });

  test("should set response headers via c.header", async () => {
    const tag = new Middleware({
      handler: (c) => {
        c.header("X-Request-Id", "abc");
      },
    });

    const api = new Api({ middlewares: [tag] as const });

    api.defineRoute({
      path: "/auth",
      method: "GET",
      handler: (c) => {
        c.header("Authorization", "Bearer test");

        return c.json(200, { ok: true });
      },
    });

    api.defineRoute({
      path: "/raw",
      method: "GET",
      handler: (c) => {
        const res = new Response("ok");

        c.header("X-Custom", "yes");

        return res;
      },
    });

    const jsonRes = await api.fetch(new Request("http://localhost/auth"));
    const rawRes = await api.fetch(new Request("http://localhost/raw"));

    expect(jsonRes.headers.get("Authorization")).toBe("Bearer test");
    expect(jsonRes.headers.get("X-Request-Id")).toBe("abc");
    expect(rawRes.headers.get("X-Custom")).toBe("yes");
    expect(await jsonRes.json()).toEqual({ ok: true });
    expect(await rawRes.text()).toBe("ok");
  });

  test("should map bare return handlers to responses", async () => {
    const api = new Api();

    api.defineRoute({
      path: "/text",
      method: "GET",
      handler: () => "Hello World",
    });

    api.defineRoute({
      path: "/json",
      method: "GET",
      handler: () => ({ message: "Hello World" }),
    });

    const textRes = await api.fetch(new Request("http://localhost/text"));
    const jsonRes = await api.fetch(new Request("http://localhost/json"));

    expect(await textRes.text()).toBe("Hello World");
    expect(await jsonRes.json()).toEqual({ message: "Hello World" });
  });

  test("should normalize prefix", async () => {
    const api = new Api({
      prefix: "/api/",
    });

    api.defineRoute({
      path: "/hello",
      method: "GET",
      handler: (c) => c.json(200, { message: "world" }),
    });

    server = await api.serve(0);

    const res = await fetch(`http://localhost:${server?.port}/api/hello`);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ message: "world" });
  });

  test("should validate request body and return 400 on failure", async () => {
    const api = new Api();
    const schema = z.object({ name: z.string() });

    api.defineRoute({
      path: "/user",
      method: "POST",
      request: { body: schema },
      handler: (c) => c.json(200, c.req.body),
    });

    server = await api.serve(0);

    // Invalid request
    const badRes = await fetch(`http://localhost:${server?.port}/user`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: 123 }), // Should be string
    });
    expect(badRes.status).toBe(400);

    // Valid request
    const goodRes = await fetch(`http://localhost:${server?.port}/user`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Alice" }),
    });
    expect(goodRes.status).toBe(200);
    const body = await goodRes.json();
    expect(body).toEqual({ name: "Alice" });
  });

  test("should execute middleware and share data via context", async () => {
    const auth = new Middleware({
      handler: () => ({ user: { id: 1, role: "admin" } }),
    });

    const api = new Api({ middlewares: [auth] as const });

    api.defineRoute({
      path: "/me",
      method: "GET",
      handler: (c) => {
        const user = c.get("user");
        return c.json(200, { role: user.role });
      },
    });

    server = await api.serve(0);

    const res = await fetch(`http://localhost:${server?.port}/me`);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ role: "admin" });
  });

  test("should short-circuit when middleware returns a Response", async () => {
    const guard = new Middleware({
      handler: (c) => c.json(403, { error: "Forbidden" }),
    });

    const api = new Api();

    api.defineRoute({
      path: "/secret",
      method: "GET",
      middlewares: [guard],
      handler: () => new Response("Should not be reached"),
    });

    server = await api.serve(0);

    const res = await fetch(`http://localhost:${server?.port}/secret`);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden" });
  });

  test("should validate output and return 400 when response schema fails", async () => {
    const api = new Api();
    const responseSchema = z.object({ name: z.string() });

    api.defineRoute({
      path: "/user",
      method: "GET",
      response: { 200: responseSchema },
      // Handler returns invalid output (name is a number, not string)
      handler: (c) => c.json(200, { name: 123 } as unknown as { name: string }),
    });

    server = await api.serve(0);

    const res = await fetch(`http://localhost:${server?.port}/user`);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toHaveProperty("message");
  });

  test("onError maps handler throws to a Response", async () => {
    const api = new Api({
      onError: {
        response: { 500: z.object({ message: z.string() }) },
        handler: (c, err) => {
          const message = err instanceof Error ? err.message : "error";

          return c.json(500, { message });
        },
      },
    });

    api.defineRoute({
      path: "/boom",
      method: "GET",
      handler: (_c) => {
        throw new Error("kaboom");
      },
    });

    const res = await api.fetch(new Request("http://localhost/boom"));

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ message: "kaboom" });
  });

  test("onError maps middleware throws to a Response", async () => {
    const guard = new Middleware({
      handler: () => {
        throw new Error("denied");
      },
    });

    const api = new Api({
      onError: {
        response: { 500: z.object({ message: z.string() }) },
        handler: (c, err) => {
          const message = err instanceof Error ? err.message : "error";

          return c.json(500, { message });
        },
      },
    });

    api.defineRoute({
      path: "/secret",
      method: "GET",
      middlewares: [guard],
      handler: () => new Response("ok"),
    });

    const res = await api.fetch(new Request("http://localhost/secret"));

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ message: "denied" });
  });

  test("without onError, middleware throws propagate", async () => {
    const guard = new Middleware({
      handler: () => {
        throw new Error("denied");
      },
    });

    const api = new Api();

    api.defineRoute({
      path: "/secret",
      method: "GET",
      middlewares: [guard],
      handler: () => new Response("ok"),
    });

    await expect(
      api.fetch(new Request("http://localhost/secret")),
    ).rejects.toThrow("denied");
  });

  test("onError maps bare rejected promises to a Response", async () => {
    const api = new Api({
      onError: {
        response: { 500: z.object({ message: z.string() }) },
        handler: (c, err) => {
          const message = err instanceof Error ? err.message : "error";

          return c.json(500, { message });
        },
      },
    });

    api.defineRoute({
      path: "/boom",
      method: "GET",
      handler: () => Promise.reject(new Error("bare-async")),
    });

    const res = await api.fetch(new Request("http://localhost/boom"));

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ message: "bare-async" });
  });

  test("validates async bare handler response schemas", async () => {
    const api = new Api();

    api.defineRoute({
      path: "/user",
      method: "GET",
      response: { 200: z.object({ name: z.string() }) },
      handler: async () => ({ name: 123 }),
    });

    const res = await api.fetch(new Request("http://localhost/user"));

    expect(res.status).toBe(400);
  });

  test("returns a Response for sync validated bare POST handler", async () => {
    const api = new Api();

    api.defineRoute({
      path: "/echo",
      method: "POST",
      request: { body: z.string() },
      response: { 200: z.string() },
      handler: () => "Hello World",
    });

    const handler = api.getRouteHandlers()["/echo"]?.POST;
    const req = new Request("http://localhost/echo", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "Hello World",
    });

    const res = await handler?.(req);

    expect(res).toBeInstanceOf(Response);
    expect(res?.status).toBe(200);
    expect(await res?.text()).toBe("Hello World");
  });

  test("onError response schemas appear in OpenAPI", async () => {
    const api = new Api({
      onError: {
        response: { 500: z.object({ message: z.string() }) },
        handler: (c) => c.json(500, { message: "fail" }),
      },
    });

    api.defineRoute({
      path: "/hello",
      method: "GET",
      handler: (c) => c.json(200, { ok: true }),
    });

    const spec = await api.getOpenApiSpec();

    expect(spec.paths["/hello"]?.get?.responses?.["500"]).toBeDefined();
  });

  test("validates bare handler request schemas via getRouteHandlers", async () => {
    const api = new Api();

    api.defineRoute({
      path: "/user",
      method: "POST",
      request: { body: z.object({ name: z.string() }) },
      handler: () => "ok",
    });

    const handler = api.getRouteHandlers()["/user"]?.POST;
    const req = new Request("http://localhost/user", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: 123 }),
    });

    const res = await handler?.(req);

    expect(res?.status).toBe(400);
  });

  test("validates bare handler response by status code", async () => {
    const api = new Api();

    api.defineRoute({
      path: "/item",
      method: "POST",
      response: { 201: z.object({ id: z.number() }) },
      handler: () => Response.json({ id: "bad" }, { status: 201 }),
    });

    const handler = api.getRouteHandlers()["/item"]?.POST;
    const req = new Request("http://localhost/item", {
      method: "POST",
    });
    const res = await handler?.(req);

    expect(res?.status).toBe(400);
  });

  test("keeps body cache scoped to one request", async () => {
    const bodyMiddleware = new Middleware({
      request: { body: z.object({ name: z.string() }) },
      handler: (c) => ({ name: c.req.body.name }),
    });

    const api = new Api();

    api.defineRoute({
      path: "/user",
      method: "POST",
      middlewares: [bodyMiddleware] as const,
      request: { body: z.object({ age: z.number() }) },
      handler: (c) =>
        c.json(200, {
          name: c.get("name"),
          age: (c.req.body as { age: number }).age,
        }),
    });

    const first = await api.fetch(
      new Request("http://localhost/user", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Alice", age: 30 }),
      }),
    );
    const second = await api.fetch(
      new Request("http://localhost/user", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Bob", age: 40 }),
      }),
    );

    expect(await first.json()).toEqual({ name: "Alice", age: 30 });
    expect(await second.json()).toEqual({ name: "Bob", age: 40 });
  });
});

describe("Api SSE", () => {
  test("should stream SSE events with text/event-stream content type", async () => {
    const api = new Api();

    api.defineSSERoute({
      path: "/events",
      handler: async function* () {
        yield { event: "tick", data: { n: 1 } };
        yield { data: { n: 2 }, id: "2" };
        yield { data: "done", retry: 1000 };
      },
    });

    const res = await api.fetch(new Request("http://localhost/events"));
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/event-stream");
    expect(res.headers.get("Cache-Control")).toBe("no-cache");
    expect(body).toBe(
      'event: tick\ndata: {"n":1}\n\nid: 2\ndata: {"n":2}\n\nretry: 1000\ndata: done\n\n',
    );
  });

  test("should write SSE comment lines for heartbeats", async () => {
    const api = new Api();

    api.defineSSERoute({
      path: "/empty",
      handler: async function* () {
        yield { comment: "keep-alive" };
        yield { comment: "line-a\nline-b", data: "ok" };
      },
    });

    const res = await api.fetch(new Request("http://localhost/empty"));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(
      ": keep-alive\n\n: line-a\n: line-b\ndata: ok\n\n",
    );
  });

  test("should validate request schema on SSE routes", async () => {
    const api = new Api();

    api.defineSSERoute({
      path: "/rooms/:roomId/events",
      request: {
        params: z.object({ roomId: z.string() }),
        query: z.object({ since: z.string() }),
      },
      handler: async function* (c) {
        yield {
          event: "joined",
          data: { roomId: c.req.params.roomId, since: c.req.query.since },
        };
      },
    });

    const bad = await api.fetch(
      new Request("http://localhost/rooms/abc/events"),
    );
    expect(bad.status).toBe(400);

    const good = await api.fetch(
      new Request("http://localhost/rooms/abc/events?since=0"),
    );
    expect(good.status).toBe(200);
    expect(await good.text()).toBe(
      'event: joined\ndata: {"roomId":"abc","since":"0"}\n\n',
    );
  });

  test("should abort c.signal and run generator cleanup when the client disconnects", async () => {
    const aborted = Promise.withResolvers<void>();
    const cleanedUp = Promise.withResolvers<void>();
    const api = new Api();

    api.defineSSERoute({
      path: "/events",
      handler: async function* (c) {
        c.signal.addEventListener("abort", () => aborted.resolve());

        try {
          yield { data: "ready" };
          await aborted.promise;
        } finally {
          cleanedUp.resolve();
        }
      },
    });

    const res = await api.fetch(new Request("http://localhost/events"));
    const reader = res.body?.getReader();

    if (!reader) throw new Error("expected a stream body");

    await reader.read();
    await reader.cancel();

    await aborted.promise;
    await cleanedUp.promise;
  });
});
