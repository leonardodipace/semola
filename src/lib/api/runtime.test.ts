import { describe, expect, test } from "bun:test";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { z } from "zod";
import { SchemaConfigError } from "./errors.js";
import { Middleware } from "./middleware.js";
import {
  applyHeaders,
  bodyHasMultipleReaders,
  createContext,
  getFullPath,
  html,
  resolveValidation,
  text,
  validatingJson,
} from "./runtime.js";

describe("runtime", () => {
  describe("context", () => {
    test("header copies onto the returned response", async () => {
      const req = new Request("http://localhost");
      const context = createContext(req);

      context.header("Authorization", "Bearer test");

      const res = applyHeaders(context, context.json(200, { ok: true }));

      expect(res.headers.get("Authorization")).toBe("Bearer test");
      expect(res.headers.get("Content-Type")).toContain("application/json");
    });

    test("header copies onto redirect responses", () => {
      const req = new Request("http://localhost");
      const context = createContext(req);

      context.header("Authorization", "Bearer test");

      const res = applyHeaders(
        context,
        context.redirect(302, "https://example.com"),
      );

      expect(res.status).toBe(302);
      expect(res.headers.get("Authorization")).toBe("Bearer test");
      expect(res.headers.get("Location")).toBe("https://example.com/");
    });
  });

  describe("response helpers", () => {
    test("text sets explicit status", async () => {
      const res = text(404, "missing");
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("missing");
    });

    test("html sets content type and status", async () => {
      const res = html(201, "<p>hi</p>");
      expect(res.status).toBe(201);
      expect(res.headers.get("Content-Type")).toBe("text/html");
      expect(await res.text()).toBe("<p>hi</p>");
    });

    test("validatingJson passes valid output", async () => {
      const validate = validatingJson({ 200: z.object({ name: z.string() }) });
      const res = await validate(200, { name: "Alice" });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ name: "Alice" });
    });

    test("validatingJson returns 400 for invalid output", async () => {
      const validate = validatingJson({ 200: z.object({ name: z.string() }) });
      const res = await validate(200, { name: 123 });
      expect(res.status).toBe(400);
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
  });

  describe("getFullPath", () => {
    test("normalizes trailing slashes on prefix and path", () => {
      expect(getFullPath({ prefix: "/api/", path: "/hello/" })).toBe(
        "/api/hello",
      );
    });

    test("adds a missing leading slash to paths and prefixes", () => {
      expect(getFullPath({ path: "*" })).toBe("/*");
      expect(getFullPath({ prefix: "api", path: "users" })).toBe("/api/users");
    });
  });

  describe("resolveValidation", () => {
    test("defaults to both enabled", () => {
      expect(resolveValidation()).toEqual({ input: true, output: true });
      expect(resolveValidation(true)).toEqual({ input: true, output: true });
    });

    test("respects partial options", () => {
      expect(resolveValidation({ input: false })).toEqual({
        input: false,
        output: true,
      });
      expect(resolveValidation({ output: false })).toEqual({
        input: true,
        output: false,
      });
    });
  });

  describe("bodyHasMultipleReaders", () => {
    test("returns false for single body reader", () => {
      expect(
        bodyHasMultipleReaders({
          middlewares: [],
          request: { body: z.object({ name: z.string() }) },
        }),
      ).toBe(false);
    });

    test("returns true when middleware and route both read body", () => {
      const mw = new Middleware({
        request: { body: z.object({ name: z.string() }) },
        handler: () => ({}),
      });

      expect(
        bodyHasMultipleReaders({
          middlewares: [mw],
          request: { body: z.object({ name: z.string(), age: z.number() }) },
        }),
      ).toBe(true);
    });
  });
});
