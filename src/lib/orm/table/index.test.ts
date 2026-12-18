import { describe, expect, test } from "bun:test";
import { check } from "../checks/index.js";
import { number, uuid } from "../column/index.js";
import { defineTable } from "./index.js";

describe("defineTable", () => {
  test("rejects incomplete check", () => {
    expect(() =>
      defineTable({
        sqlName: "posts",
        columns: { age: number("age") },
        checks: (columns) => [check("incomplete_check").on(columns.age)],
      }),
    ).toThrow("Check incomplete_check requires .where(sql)");
  });

  test("rejects an empty composite key or one mixed with .primaryKey()", () => {
    expect(() =>
      defineTable({
        sqlName: "links",
        columns: { a: uuid("a"), b: uuid("b") },
        primaryKey: () => [],
      }),
    ).toThrow("Table links primaryKey needs at least one column");
    expect(() =>
      defineTable({
        sqlName: "links",
        columns: {
          a: uuid("a").primaryKey().notNull(),
          b: uuid("b").notNull(),
        },
        primaryKey: (columns) => [columns.a, columns.b],
      }),
    ).toThrow("Table links sets primaryKey and column a.primaryKey(); use one");
    expect(() =>
      defineTable({
        sqlName: "links",
        columns: { a: uuid("a").notNull(), b: uuid("b") },
        // @ts-expect-error key columns must be .notNull()
        primaryKey: (columns) => [columns.a, columns.b],
      }),
    ).toThrow("Table links primaryKey column b needs .notNull()");
    expect(() =>
      defineTable({
        sqlName: "links",
        columns: { a: uuid("a").notNull() },
        primaryKey: () => ["typo"] as never,
      }),
    ).toThrow("Table links primaryKey column typo is not a column");
    expect(() =>
      defineTable({
        sqlName: "links",
        columns: { a: uuid("a").notNull().unique(), b: uuid("b").notNull() },
        primaryKey: (columns) => [columns.a, columns.b],
      }),
    ).toThrow(
      "Table links primaryKey column a is .unique(); make it the only key column",
    );
  });
});
