import { describe, expect, test } from "bun:test";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { z } from "zod";
import { SchemaConfigError } from "./errors.js";
import {
  validateBody,
  validateCookies,
  validateHeaders,
  validateQuery,
  validateSchema,
} from "./validate.js";

describe("validate", () => {
  describe("validateSchema", () => {
    test("should format validation errors into a readable string", async () => {
      const schema = z.object({
        user: z.object({
          email: z.email(),
        }),
        age: z.number(),
      });

      const invalid = { user: { email: "invalid" } };

      const runValidation = () => {
        validateSchema(schema, invalid);
      };

      expect(runValidation).toThrow(
        expect.objectContaining({
          message: expect.stringContaining("user.email:"),
        }),
      );
      expect(runValidation).toThrow(
        expect.objectContaining({
          message: expect.stringContaining("age:"),
        }),
      );
    });

    test("should throw SchemaConfigError for async schemas", () => {
      const schema = {
        "~standard": {
          version: 1,
          vendor: "test",
          validate: () => Promise.resolve({ value: {} }),
        },
      } as StandardSchemaV1;

      expect(() => validateSchema(schema, {})).toThrow(SchemaConfigError);
    });
  });

  describe("validateBody", () => {
    test("should validate JSON body and return parsed data", async () => {
      const schema = z.object({ id: z.number() });
      const req = new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: 123 }),
      });

      const data = await validateBody(req, schema);

      expect(data).toEqual({ id: 123 });
    });

    test("should throw ParseError for malformed JSON", async () => {
      const req = new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{ invalid json }",
      });

      const promise = validateBody(req, z.any());
      await expect(promise).rejects.toMatchObject({
        name: "ParseError",
      });
    });
  });

  describe("validateQuery", () => {
    test("should decode query values and preserve empty flags", async () => {
      const schema = z.object({
        q: z.string(),
        encoded: z.string(),
        empty: z.string(),
        flag: z.string(),
        tags: z.array(z.string()),
      });
      const req = new Request(
        "http://localhost?q=two+words&encoded=a%20b&empty=&flag&tags=a&tags=b",
      );

      const data = await validateQuery(req, schema);

      expect(data).toEqual({
        q: "two words",
        encoded: "a b",
        empty: "",
        flag: "",
        tags: ["a", "b"],
      });
    });
  });

  describe("validateHeaders", () => {
    test("should validate normalized lowercase headers", async () => {
      const schema = z.object({
        "x-api-key": z.string(),
      });
      const req = new Request("http://localhost", {
        headers: { "X-API-KEY": "secret-123" },
      });

      const data = await validateHeaders(req, schema);

      expect(data).toEqual({ "x-api-key": "secret-123" });
    });
  });

  describe("validateCookies", () => {
    test("should decode cookies and ignore flag-only cookies", async () => {
      const schema = z.object({
        session: z.string(),
        empty: z.string(),
        plus: z.string(),
      });
      const req = new Request("http://localhost", {
        headers: { cookie: " session=s%201; flag; empty= ; plus=a+b" },
      });

      const data = await validateCookies(req, schema);

      expect(data).toEqual({ session: "s 1", empty: "", plus: "a+b" });
    });
  });
});
