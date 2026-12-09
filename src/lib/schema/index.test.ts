import { describe, expect, test } from "bun:test";
import type { StandardSchemaV1 } from "@standard-schema/spec";

import {
  any,
  array,
  date,
  enumValues,
  literal,
  number,
  object,
  optional,
  record,
  SchemaError,
  string,
  tuple,
  union,
} from "./index.js";

describe("semola/schema", () => {
  test("validates objects with optional keys", () => {
    const schema = object({
      name: string(),
      age: number().optional(),
      nickname: optional(string()),
    });

    expect(schema.parse({ name: "Ada" })).toEqual({ name: "Ada" });
    expect(schema.parse({ name: "Ada", age: 36, nickname: "A" })).toEqual({
      name: "Ada",
      age: 36,
      nickname: "A",
    });
    expect(() => schema.parse({})).toThrow(SchemaError);
  });

  test("implements Standard Schema V1", async () => {
    const schema = object({
      user: object({ email: string().email() }),
      age: number(),
    });

    const standard = schema as StandardSchemaV1;
    expect(standard["~standard"].version).toBe(1);
    expect(standard["~standard"].vendor).toBe("semola");

    const success = standard["~standard"].validate({
      user: { email: "user@example.com" },
      age: 30,
    });

    expect(success).not.toBeInstanceOf(Promise);

    if (success instanceof Promise) {
      throw new Error("expected sync validation");
    }

    if (success.issues) {
      throw new Error("expected success");
    }

    expect(success.value).toEqual({
      user: { email: "user@example.com" },
      age: 30,
    });

    const failure = standard["~standard"].validate({
      user: { email: "bad" },
    });

    expect(failure).not.toBeInstanceOf(Promise);

    if (failure instanceof Promise) {
      throw new Error("expected sync validation");
    }

    expect(failure.issues?.length).toBeGreaterThan(0);
  });

  test("emits JSON Schema for OpenAPI consumers", () => {
    const schema = object({
      name: string().min(1),
      tags: array(string()).optional(),
      status: enumValues(["open", "closed"]),
    });

    const jsonSchema = schema.toJsonSchema();

    expect(jsonSchema.type).toBe("object");
    expect(jsonSchema.required).toEqual(["name", "status"]);

    const standard = schema["~standard"].jsonSchema.input({
      target: "draft-2020-12",
    });

    expect(standard.type).toBe("object");
  });

  test("reports nested issue paths", () => {
    const schema = object({
      user: object({ email: string().email() }),
    });

    const result = schema.safeParse({ user: { email: "bad" } });

    expect(result.success).toBe(false);

    if (result.success) {
      return;
    }

    expect(result.error.issues[0]?.path).toEqual(["user", "email"]);
  });

  test("composites prefix paths for inlined object elements", () => {
    const item = object({ name: string() });

    const arrayResult = array(item).safeParse([{ name: 123 }]);
    expect(arrayResult.success).toBe(false);
    if (!arrayResult.success) {
      expect(arrayResult.error.issues[0]?.path).toEqual([0, "name"]);
    }

    const notObject = array(item).safeParse([5]);
    expect(notObject.success).toBe(false);
    if (!notObject.success) {
      expect(notObject.error.issues[0]?.path).toEqual([0]);
    }

    const nested = object({ items: array(item) }).safeParse({
      items: [{ name: 123 }],
    });
    expect(nested.success).toBe(false);
    if (!nested.success) {
      expect(nested.error.issues[0]?.path).toEqual(["items", 0, "name"]);
    }

    const tupleResult = tuple([item]).safeParse([{ name: 123 }]);
    expect(tupleResult.success).toBe(false);
    if (!tupleResult.success) {
      expect(tupleResult.error.issues[0]?.path).toEqual([0, "name"]);
    }

    const recordResult = record(item).safeParse({ a: { name: 123 } });
    expect(recordResult.success).toBe(false);
    if (!recordResult.success) {
      expect(recordResult.error.issues[0]?.path).toEqual(["a", "name"]);
    }

    const mixed = array(object({ name: string(), d: date() }));
    const mixedName = mixed.safeParse([{ name: 123, d: new Date() }]);
    expect(mixedName.success).toBe(false);
    if (!mixedName.success) {
      expect(mixedName.error.issues[0]?.path).toEqual([0, "name"]);
    }

    const mixedDate = mixed.safeParse([{ name: "ok", d: "not-a-date" }]);
    expect(mixedDate.success).toBe(false);
    if (!mixedDate.success) {
      expect(mixedDate.error.issues[0]?.path).toEqual([0, "d"]);
    }
  });

  test("regex validation resets lastIndex for global patterns", () => {
    const schema = string().regex(/a/g);

    expect(schema.safeParse("a").success).toBe(true);
    expect(schema.safeParse("a").success).toBe(true);
  });

  test("regex JSON Schema omits pattern when flags would desync", () => {
    expect(string().regex(/foo/).toJsonSchema().pattern).toBe("foo");
    expect(string().regex(/foo/i).toJsonSchema().pattern).toBeUndefined();
    expect(string().regex(/foo/).regex(/bar/i).toJsonSchema().pattern).toBe(
      "foo",
    );
    expect(string().regex(/foo/i).parse("FOO")).toBe("FOO");
  });

  test("union of objects with literals keeps the matched output", () => {
    const schema = union([
      object({ type: literal("a"), value: string() }),
      object({ type: literal("b"), value: number() }),
    ]);

    expect(schema.parse({ type: "a", value: "hi" })).toEqual({
      type: "a",
      value: "hi",
    });
    expect(schema.parse({ type: "b", value: 2 })).toEqual({
      type: "b",
      value: 2,
    });
  });

  test("object key presence uses own properties only", () => {
    expect(object({ constructor: string() }).safeParse({}).success).toBe(false);
    expect(object({ constructor: any() }).safeParse({}).success).toBe(false);
    expect(object({ valueOf: number().optional() }).safeParse({}).success).toBe(
      true,
    );
    expect(
      object({ constructor: string() }).parse({ constructor: "ok" }),
    ).toEqual({ constructor: "ok" });
  });

  test("success results are not overwritten by later validates", () => {
    const schema = object({ id: number() });
    const first = schema.safeParse({ id: 1 });
    const second = schema.safeParse({ id: 2 });

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);

    if (first.success) {
      expect(first.data).toEqual({ id: 1 });
    }

    if (second.success) {
      expect(second.data).toEqual({ id: 2 });
    }

    const stdFirst = schema["~standard"].validate({ id: 3 });
    const stdSecond = schema["~standard"].validate({ id: 4 });

    if (stdFirst instanceof Promise || stdSecond instanceof Promise) {
      throw new Error("expected sync validation");
    }

    if (stdFirst.issues || stdSecond.issues) {
      throw new Error("expected success");
    }

    expect(stdFirst.value).toEqual({ id: 3 });
    expect(stdSecond.value).toEqual({ id: 4 });
  });
});
