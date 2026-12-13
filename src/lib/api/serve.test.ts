import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { z } from "zod";
import { Api } from "./api.js";
import { MAX_BODY_BYTES, serveWithNode } from "./serve.js";
import type { ApiServer } from "./types.js";

let server: ApiServer | undefined;

afterEach(async () => {
  mock.restore();
  await server?.stop(true);
  server = undefined;
});

const createApi = () => {
  const api = new Api();

  api.defineRoute({
    path: "/users/:id",
    method: "GET",
    request: { params: z.object({ id: z.string() }) },
    handler: (c) => c.json(200, { id: c.req.params.id }),
  });

  api.defineRoute({
    path: "/echo",
    method: "POST",
    request: { body: z.object({ name: z.string() }) },
    handler: (c) => c.json(200, c.req.body),
  });

  return api;
};

// fetch() resolves "//a/b" against the base URL and refuses to fake
// Content-Length, so send these requests through node:http directly.
const rawRequest = (
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string> } = {},
) => {
  const { request } = process.getBuiltinModule("node:http");

  return new Promise<string>((resolve, reject) => {
    const req = request({ port, path, ...options }, async (res) => {
      let text = "";

      for await (const chunk of res) {
        text += chunk;
      }

      resolve(`${res.statusCode} ${text}`);
    });

    req.on("error", reject);
    req.end();
  });
};

describe("serveWithNode", () => {
  test("routes requests through the fetch handler", async () => {
    server = await serveWithNode(0, createApi().fetch);

    const res = await fetch(new URL("/users/42", server.url));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "42" });
  });

  test("keeps every Set-Cookie header", async () => {
    server = await serveWithNode(0, () => {
      const headers = new Headers();
      headers.append("Set-Cookie", "a=1");
      headers.append("Set-Cookie", "b=2");

      return new Response(null, { headers });
    });

    const res = await fetch(server.url);

    expect(res.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
  });

  test("responds 500 when the handler throws", async () => {
    spyOn(console, "error").mockImplementation(() => {});

    server = await serveWithNode(0, () => {
      throw new Error("boom");
    });

    const res = await fetch(server.url);

    expect(res.status).toBe(500);
  });

  test("responds 500 when the handler rejects with no reason", async () => {
    spyOn(console, "error").mockImplementation(() => {});

    server = await serveWithNode(0, () => Promise.reject());

    const res = await fetch(server.url);

    expect(res.status).toBe(500);
  });

  test("passes the request body to the handler", async () => {
    server = await serveWithNode(0, createApi().fetch);

    const res = await fetch(new URL("/echo", server.url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Ada" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: "Ada" });
  });

  test("lets in-flight requests finish on a graceful stop", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    const running = await serveWithNode(0, async () => {
      started.resolve();
      await release.promise;

      return new Response("finished");
    });
    server = running;

    const pending = fetch(running.url);

    await started.promise;

    const stopped = running.stop();

    release.resolve();

    const res = await pending;

    expect(await res.text()).toBe("finished");

    await stopped;
    server = undefined;
  });

  test("aborts the request signal when the client disconnects", async () => {
    const aborted = Promise.withResolvers<void>();

    server = await serveWithNode(0, (req) => {
      req.signal.addEventListener("abort", () => aborted.resolve());

      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("hi"));
        },
      });

      return new Response(body);
    });

    const client = new AbortController();
    const res = await fetch(server.url, { signal: client.signal });

    await res.body?.getReader().read();
    client.abort();

    await aborted.promise;
  });

  test("answers HEAD even when the body cannot be cancelled", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});

    server = await serveWithNode(0, () => {
      const response = new Response("locked");

      response.body?.getReader();

      return response;
    });

    const res = await fetch(server.url, { method: "HEAD" });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
    expect(logged).not.toHaveBeenCalled();
  });

  test("rejects when the port is taken", async () => {
    server = await serveWithNode(0, createApi().fetch);

    await expect(
      serveWithNode(server.port, createApi().fetch),
    ).rejects.toThrow();
  });

  test("drops headers from a response that failed to send", async () => {
    spyOn(console, "error").mockImplementation(() => {});

    server = await serveWithNode(0, () => {
      const response = new Response("locked", {
        headers: { "Set-Cookie": "session=x" },
      });

      response.body?.getReader();

      return response;
    });

    const res = await fetch(server.url);

    expect(res.status).toBe(500);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await res.text()).toBe("Internal Server Error");
  });

  test("refuses a declared body over the size limit", async () => {
    server = await serveWithNode(0, () => new Response("read"));

    const body = await rawRequest(server.port, "/", {
      method: "POST",
      headers: { "content-length": String(MAX_BODY_BYTES + 1) },
    });

    expect(body).toBe("413 Payload Too Large");
  });

  test("refuses a chunked body once it passes the size limit", async () => {
    const { request } = process.getBuiltinModule("node:http");

    server = await serveWithNode(0, () => new Response("read"));

    const port = server.port;
    const megabyte = Buffer.alloc(1024 * 1024);

    const status = await new Promise<number | undefined>((resolve) => {
      const req = request({ port, method: "POST" }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });

      req.on("error", () => resolve(undefined));

      // No Content-Length, so Node sends the body chunked, without end.
      const pump = () => {
        while (req.write(megabyte)) {
          // Keep writing until the socket pushes back.
        }

        req.once("drain", pump);
      };

      pump();
    });

    expect(status).toBe(413);
  });

  test("keeps only the path of a proxy-style request target", async () => {
    server = await serveWithNode(0, (req) => new Response(req.url));

    const body = await rawRequest(server.port, "https://evil.example/a?b=1", {
      headers: { host: "api.test" },
    });

    expect(body).toBe("200 http://api.test/a?b=1");
  });

  test("keeps a leading double slash in the path", async () => {
    server = await serveWithNode(0, (req) => {
      return new Response(new URL(req.url).pathname);
    });

    const body = await rawRequest(server.port, "//admin/users");

    expect(body).toBe("200 //admin/users");
  });

  test("ignores a Host header that tries to inject a path", async () => {
    server = await serveWithNode(0, (req) => {
      return new Response(new URL(req.url).pathname);
    });

    const body = await rawRequest(server.port, "/users", {
      headers: { host: "evil/admin" },
    });

    expect(body).toBe("200 /users");
  });
});

describe("Api.serve", () => {
  test("rejects at startup when routes are misconfigured", async () => {
    const api = createApi();

    api.defineRoute({ path: "/echo", method: "POST", handler: () => "again" });

    await expect(api.serve(0)).rejects.toThrow();
  });
});
