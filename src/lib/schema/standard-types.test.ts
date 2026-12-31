import { describe, expect, expectTypeOf, test } from "bun:test";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { InferOutput as ApiInferOutput } from "../api/types.js";
import {
  array,
  enumValues,
  number,
  object,
  optional,
  string,
  tuple,
  union,
} from "./schema.js";
import type { SchemaBase } from "./types.js";

describe("Standard Schema type inference", () => {
  test("~standard.types is omitted at runtime", () => {
    const schema = string();

    expect(schema["~standard"].version).toBe(1);
    expect(schema["~standard"].vendor).toBe("semola");
    expect(Object.hasOwn(schema["~standard"], "types")).toBe(false);
  });

  test("StandardSchemaV1.InferOutput reads schema output", () => {
    const schema = object({
      name: string(),
      age: number(),
    });

    type SpecOut = StandardSchemaV1.InferOutput<typeof schema>;
    type SpecIn = StandardSchemaV1.InferInput<typeof schema>;
    type ApiOut = ApiInferOutput<typeof schema>;
    type Types = (typeof schema)["~standard"]["types"];

    const specOut: SpecOut = { name: "Ada", age: 36 };
    const specIn: SpecIn = { name: "Ada", age: 36 };
    const apiOut: ApiOut = { name: "Ada", age: 36 };
    const types: Types = { input: specIn, output: specOut };

    void types;
    void apiOut;

    // @ts-expect-error age is required on inferred output
    const _missingAge: SpecOut = { name: "Ada" };
    // @ts-expect-error name must be string
    const _badName: SpecOut = { name: 1, age: 36 };
    // @ts-expect-error api InferOutput matches schema output
    const _apiBad: ApiOut = { name: "Ada" };

    void _missingAge;
    void _badName;
    void _apiBad;
  });

  test("object output is a plain shape with optional and nested keys", () => {
    const schema = object({
      id: string(),
      age: optional(number()),
      address: object({ city: string(), zip: optional(string()) }),
      tags: array(object({ name: string() })),
      contact: union([
        object({ email: string() }),
        object({ phone: string() }),
      ]),
      pair: tuple([object({ x: number() }), string()]),
    });

    const parsed = schema.parse({
      id: "u_1",
      address: { city: "Rome" },
      tags: [{ name: "admin" }],
      contact: { email: "hi@semo.la" },
      pair: [{ x: 1 }, "a"],
    });

    expectTypeOf(parsed).toEqualTypeOf<{
      id: string;
      age?: number;
      address: { city: string; zip?: string };
      tags: { name: string }[];
      contact: { email: string } | { phone: string };
      pair: readonly [{ x: number }, string];
    }>();
  });

  test("enum output is the union of its members", () => {
    const inline = enumValues(["en", "it"]);
    const explicit = enumValues(["en", "it"] as const);
    const inObject = object({ locale: enumValues(["en", "it"]) });

    expectTypeOf(inline.parse("en")).toEqualTypeOf<"en" | "it">();
    expectTypeOf(explicit.parse("en")).toEqualTypeOf<"en" | "it">();
    expectTypeOf(inObject.parse({ locale: "en" })).toEqualTypeOf<{
      locale: "en" | "it";
    }>();
  });

  test("generic fields do not hide concrete keys", () => {
    const parsePage = <T extends SchemaBase>(item: T, data: unknown) => {
      const page = object({ item, total: number() }).parse(data);

      return page.total;
    };

    const total = parsePage(string(), { item: "a", total: 1 });

    expect(total).toBe(1);
    expectTypeOf(total).toEqualTypeOf<number>();
  });

  test("all-optional object output accepts a value with unrelated keys", () => {
    const schema = object({ page: optional(string()) });
    const filters = { search: "semola" };
    const readPage = (query: ApiInferOutput<typeof schema>) => query.page;

    expect(readPage(filters)).toBeUndefined();
  });
});
