import { describe, expect, test } from "bun:test";
import { check } from "../checks/index.js";
import { number } from "../column/index.js";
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
});
