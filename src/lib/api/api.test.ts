import { afterEach, describe, expect, test } from "bun:test";
import { z } from "zod";
import { nullable, object, string } from "../schema/schema.js";
import type { ObjectShape } from "../schema/types.js";
import { Api } from "./api.js";
import { Middleware } from "./middleware.js";
import type { ApiServer } from "./types.js";

let server: ApiServer | undefined;

afterEach(async () => {
  await server?.stop(true);
  server = undefined;
});

describe("Api Core", () => {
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

  test("should reuse compiled routes across fetch calls", async () => {
    const api = new Api();

    api.defineRoute({
      path: "/hello",
      method: "GET",
      handler: () => "ok",
    });

    const first = api.getRouteHandlers();
    const second = api.getRouteHandlers();

    expect(first).toBe(second);
    expect(first["/hello"]?.GET).toBe(second["/hello"]?.GET);

    await api.fetch(new Request("http://localhost/hello"));

    const third = api.getRouteHandlers();

    expect(third).toBe(first);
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

    const badRes = await fetch(`http://localhost:${server?.port}/user`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: 123 }), // Should be string
    });
    expect(badRes.status).toBe(400);

    const goodRes = await fetch(`http://localhost:${server?.port}/user`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Alice" }),
    });
    expect(goodRes.status).toBe(200);
    const body = await goodRes.json();
    expect(body).toEqual({ name: "Alice" });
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

  test("should validate body across multiple middlewares", async () => {
    const mw1 = new Middleware({
      request: { body: z.object({ a: z.string() }) },
      handler: (c) => ({ fieldA: c.req.body.a }),
    });

    const mw2 = new Middleware({
      request: { body: z.object({ b: z.number() }) },
      handler: (c) => ({ fieldB: c.req.body.b }),
    });

    const api = new Api();

    api.defineRoute({
      path: "/multi",
      method: "POST",
      middlewares: [mw1, mw2] as const,
      handler: (c) => {
        return c.json(200, {
          a: c.get("fieldA"),
          b: c.get("fieldB"),
        });
      },
    });

    server = await api.serve(0);

    const res = await fetch(`http://localhost:${server?.port}/multi`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ a: "hello", b: 42 }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ a: "hello", b: 42 });
  });

  test("should skip input validation when validation is false", async () => {
    const api = new Api({ validation: false });
    const schema = z.object({ name: z.string() });

    api.defineRoute({
      path: "/user",
      method: "POST",
      request: { body: schema },
      response: { 200: schema },
      handler: (c) => c.json(200, { ok: true } as never),
    });

    server = await api.serve(0);

    const res = await fetch(`http://localhost:${server?.port}/user`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: 123 }),
    });

    expect(res.status).toBe(200);
  });

  test("should skip only input validation when validation.input is false", async () => {
    const api = new Api({ validation: { input: false } });
    const schema = z.object({ name: z.string() });

    api.defineRoute({
      path: "/user",
      method: "POST",
      request: { body: schema },
      handler: (c) => c.json(200, { ok: true }),
    });
    api.defineRoute({
      path: "/user",
      method: "GET",
      response: { 200: schema },
      handler: (c) => c.json(200, { name: 123 } as unknown as { name: string }),
    });

    server = await api.serve(0);

    const res = await fetch(`http://localhost:${server?.port}/user`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: 123 }),
    });

    expect(res.status).toBe(200);
    expect((await fetch(`http://localhost:${server?.port}/user`)).status).toBe(
      400,
    );
  });

  test("should skip only output validation when validation.output is false", async () => {
    const api = new Api({ validation: { output: false } });
    const schema = z.object({ name: z.string() });

    api.defineRoute({
      path: "/user",
      method: "GET",
      response: { 200: schema },
      handler: (c) => c.json(200, { name: 123 } as unknown as { name: string }),
    });
    api.defineRoute({
      path: "/user",
      method: "POST",
      request: { body: schema },
      handler: (c) => c.json(200, { ok: true }),
    });

    server = await api.serve(0);

    const res = await fetch(`http://localhost:${server?.port}/user`);
    expect(res.status).toBe(200);

    const invalid = await fetch(`http://localhost:${server?.port}/user`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: 123 }),
    });
    expect(invalid.status).toBe(400);
  });

  test("should expose OpenAPI spec from the api instance", async () => {
    const api = new Api({
      openapi: { title: "Test API", version: "2.0.0" },
    });

    api.defineRoute({
      path: "/hello",
      method: "GET",
      handler: (c) => c.json(200, { ok: true }),
    });

    const spec = await api.getOpenApiSpec();

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.title).toBe("Test API");
    expect(spec.info.version).toBe("2.0.0");
  });

  test("should validate output and return 400 when response schema fails", async () => {
    const api = new Api();
    const responseSchema = z.object({ name: z.string() });

    api.defineRoute({
      path: "/user",
      method: "GET",
      response: { 200: responseSchema },
      handler: (c) => c.json(200, { name: 123 } as unknown as { name: string }),
    });

    server = await api.serve(0);

    const res = await fetch(`http://localhost:${server?.port}/user`);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toHaveProperty("message");
  });

  test("should reject nested extra keys and allow union member keys in c.json", () => {
    const NestedUserSchema = z.object({
      user: z.object({
        id: z.string(),
        name: z.string(),
      }),
    });

    const EventSchema = z.discriminatedUnion("type", [
      z.object({
        type: z.literal("click"),
        x: z.number(),
      }),
      z.object({
        type: z.literal("key"),
        key: z.string(),
      }),
    ]);

    const nestedExtra = {
      user: {
        id: "1",
        name: "Alice",
        password: "secret",
      },
    };

    const clickEvent = { type: "click" as const, x: 10 };
    const keyEvent = { type: "key" as const, key: "Enter" };
    const clickExtra = { type: "click" as const, x: 10, extra: true };

    const api = new Api();

    api.defineRoute({
      path: "/nested-ok",
      method: "GET",
      response: { 200: NestedUserSchema },
      handler: (c) => {
        return c.json(200, {
          user: { id: "1", name: "Alice" },
        });
      },
    });

    api.defineRoute({
      path: "/nested-extra",
      method: "GET",
      response: { 200: NestedUserSchema },
      handler: (c) => {
        // @ts-expect-error password is not part of the nested response schema
        return c.json(200, nestedExtra);
      },
    });

    api.defineRoute({
      path: "/union-click",
      method: "GET",
      response: { 200: EventSchema },
      handler: (c) => {
        return c.json(200, clickEvent);
      },
    });

    api.defineRoute({
      path: "/union-key",
      method: "GET",
      response: { 200: EventSchema },
      handler: (c) => {
        return c.json(200, keyEvent);
      },
    });

    api.defineRoute({
      path: "/union-extra",
      method: "GET",
      response: { 200: EventSchema },
      handler: (c) => {
        // @ts-expect-error extra is not part of the click member
        return c.json(200, clickExtra);
      },
    });

    expect(api).toBeDefined();
  });

  test("generic route helper can echo a parsed semola body", () => {
    const echoRoute = <Shape extends ObjectShape>(shape: Shape) => {
      const schema = nullable(object({ ...shape, id: string() }));

      return new Api().defineRoute({
        path: "/echo",
        method: "POST",
        request: { body: schema },
        response: { 200: schema },
        handler: (c) => c.json(200, c.req.body),
      });
    };

    expect(echoRoute({ name: string() })).toBeDefined();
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

  test("without onError, handler throws propagate", async () => {
    const api = new Api();

    api.defineRoute({
      path: "/boom",
      method: "GET",
      handler: (_c) => {
        throw new Error("kaboom");
      },
    });

    expect(api.fetch(new Request("http://localhost/boom"))).rejects.toThrow(
      "kaboom",
    );
  });

  test("onError maps bare sync throws to a Response", async () => {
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
      handler: () => {
        throw new Error("bare-sync");
      },
    });

    const res = await api.fetch(new Request("http://localhost/boom"));

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ message: "bare-sync" });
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

  test("calls bare handlers on every request and maps JSON primitives", async () => {
    const api = new Api();
    let calls = 0;

    api.defineRoute({
      path: "/count",
      method: "GET",
      handler: () => {
        calls++;

        return { calls };
      },
    });
    api.defineRoute({ path: "/flag", method: "GET", handler: () => false });
    api.defineRoute({ path: "/empty", method: "GET", handler: () => null });

    const first = await api.fetch(new Request("http://localhost/count"));
    const second = await api.fetch(new Request("http://localhost/count"));
    const flag = await api.fetch(new Request("http://localhost/flag"));
    const empty = await api.fetch(new Request("http://localhost/empty"));

    expect(await first.json()).toEqual({ calls: 1 });
    expect(await second.json()).toEqual({ calls: 2 });
    expect(await flag.json()).toBe(false);
    expect(await empty.json()).toBe(null);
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

  test("keeps middleware extension return objects unchanged", async () => {
    const authData = { user: { role: "admin" } };
    const auth = new Middleware({ handler: () => authData });
    const label = new Middleware({
      handler: (c) => ({ label: (c.get("user") as { role: string }).role }),
    });

    const api = new Api();

    api.defineRoute({
      path: "/me",
      method: "GET",
      middlewares: [auth, label] as const,
      handler: (c) =>
        c.json(200, {
          role: (c.get("user") as { role: string }).role,
          label: c.get("label"),
        }),
    });

    const res = await api.fetch(new Request("http://localhost/me"));

    expect(await res.json()).toEqual({ role: "admin", label: "admin" });
    expect(authData).toEqual({ user: { role: "admin" } });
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

  test("should expose middleware extensions via c.get on SSE routes", async () => {
    const auth = new Middleware({
      handler: () => ({ userId: "user-1" }),
    });

    const api = new Api({ middlewares: [auth] as const });

    api.defineSSERoute({
      path: "/notifications",
      handler: async function* (c) {
        yield { event: "connected", data: { userId: c.get("userId") } };
      },
    });

    const res = await api.fetch(new Request("http://localhost/notifications"));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(
      'event: connected\ndata: {"userId":"user-1"}\n\n',
    );

    const guard = new Middleware({
      handler: (c) => c.json(401, { message: "Unauthorized" }),
    });

    api.defineSSERoute({
      path: "/secret",
      middlewares: [guard],
      handler: async function* () {
        yield { data: "should-not-send" };
      },
    });

    const denied = await api.fetch(new Request("http://localhost/secret"));

    expect(denied.status).toBe(401);
    expect(await denied.json()).toEqual({ message: "Unauthorized" });
  });

  test("should call gen.return when the client disconnects", async () => {
    let cleanedUp = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = new Api();

    api.defineSSERoute({
      path: "/live",
      handler: async function* () {
        try {
          yield { data: "start" };
          await gate;
          yield { data: "never" };
        } finally {
          cleanedUp = true;
        }
      },
    });

    server = await api.serve(0);

    const res = await fetch(`http://localhost:${server?.port}/live`);
    const reader = res.body?.getReader();

    const first = await reader?.read();
    expect(first?.done).toBe(false);

    await reader?.cancel();
    release();
    await Bun.sleep(20);

    expect(cleanedUp).toBe(true);
  });

  test("should abort c.signal on disconnect so handlers can clean up while awaiting", async () => {
    const log: string[] = [];
    const api = new Api();

    api.defineSSERoute({
      path: "/events",
      handler: async function* (c) {
        c.signal.addEventListener("abort", () => log.push("signal aborted"));

        try {
          yield { event: "ready", data: "1" };
          await new Promise<void>((_resolve, reject) => {
            if (c.signal.aborted) {
              reject(c.signal.reason);
              return;
            }

            c.signal.addEventListener("abort", () => reject(c.signal.reason), {
              once: true,
            });
          });
          yield { data: "never" };
        } catch {
          // client disconnect
        } finally {
          log.push("generator finally ran");
        }
      },
    });

    server = await api.serve(0);

    const ctrl = new AbortController();
    const res = await fetch(`http://localhost:${server?.port}/events`, {
      signal: ctrl.signal,
    });
    const reader = res.body?.getReader();
    await reader?.read();
    ctrl.abort();

    await Bun.sleep(50);

    expect(log).toEqual(["signal aborted", "generator finally ran"]);
  });
});
