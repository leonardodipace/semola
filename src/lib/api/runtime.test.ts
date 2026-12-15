import { describe, expect, test } from "bun:test";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { z } from "zod";
import { SchemaConfigError } from "./errors.js";
import {
  applyHeaders,
  bodyHasMultipleReaders,
  createContext,
  getFullPath,
  html,
  json,
  redirect,
  text,
  validatingJson,
} from "./runtime.js";

describe("runtime", () => {
  test("validatingJson skips validation for unlisted status", async () => {
    const validate = validatingJson({ 200: z.object({ name: z.string() }) });
    const res = await validate(404, { name: 123 });
    expect(res.status).toBe(404);
  });

  test("validatingJson rethrows schema config errors", () => {
    const schema = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: () => Promise.resolve({ value: {} }),
      },
    } as StandardSchemaV1;
    const validate = validatingJson({ 200: schema });

    expect(() => validate(200, {})).toThrow(SchemaConfigError);
  });

  test("getFullPath normalizes slashes and a root prefix", () => {
    expect(getFullPath({ prefix: "/api/", path: "/hello/" })).toBe(
      "/api/hello",
    );
    expect(getFullPath({ prefix: "/", path: "/hello" })).toBe("/hello");
    expect(getFullPath({ path: "*" })).toBe("/*");
    expect(getFullPath({ prefix: "api", path: "users" })).toBe("/api/users");
    expect(getFullPath({ prefix: "/api", path: "/" })).toBe("/api");
  });

  test("text, json and html set status, body and content type", async () => {
    const res = text(404, "missing");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("missing");
    expect(json(201, { id: 1 }).status).toBe(201);

    const page = html(200, "<p>hi</p>");
    expect(page.headers.get("Content-Type")).toBe("text/html");
    expect(await page.text()).toBe("<p>hi</p>");
  });

  test("redirect returns redirect response and keeps context headers", () => {
    const res = redirect(302, "https://example.com");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://example.com/");

    const context = createContext(new Request("http://localhost"));
    context.header("Authorization", "Bearer test");

    const withHeaders = applyHeaders(
      context,
      context.redirect(302, "https://example.com"),
    );
    expect(withHeaders.status).toBe(302);
    expect(withHeaders.headers.get("Authorization")).toBe("Bearer test");
    expect(withHeaders.headers.get("Location")).toBe("https://example.com/");
  });

  test("createContext keeps the raw request and leaves req empty", () => {
    const req = new Request("http://localhost/hello");
    const context = createContext(req);

    expect(context.raw).toBe(req);
    expect(context.req.body).toBeUndefined();
  });

  test("bodyHasMultipleReaders is false for a single body reader", () => {
    expect(
      bodyHasMultipleReaders({
        middlewares: [],
        request: { body: z.object({ name: z.string() }) },
      }),
    ).toBe(false);
  });
});
