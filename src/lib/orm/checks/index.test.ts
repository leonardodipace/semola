import { describe, expect, test } from "bun:test";
import { number, string } from "../column/index.js";
import { snapshotSchema } from "../migrations/snapshot.js";
import { defineTable } from "../table/index.js";
import { check } from "./index.js";

describe("orm checks", () => {
  test("check builder chains on and where", () => {
    const built = check("posts_age_check").on(number("age")).where("age > 21");

    expect(built.sqlName).toBe("posts_age_check");
    expect(built.expression).toBe("age > 21");
    expect(built.columns.map((column) => column.sqlName)).toEqual(["age"]);

    const pending = check("order_check").on(string("b"), string("a"));

    expect(pending.columns.map((column) => column.sqlName)).toEqual(["b", "a"]);
  });

  test("supports where before on", () => {
    const built = check("posts_age_check").where("age > 21").on(number("age"));

    expect(built.expression).toBe("age > 21");
    expect(built.columns[0]?.sqlName).toBe("age");
  });

  test("rejects empty column list", () => {
    expect(() => check("empty_check").where("x = 1").on()).toThrow(
      "Check empty_check requires at least one column",
    );
  });

  test("rejects empty expression", () => {
    expect(() =>
      check("posts_age_check").on(number("age")).where("   "),
    ).toThrow("Check posts_age_check expression cannot be empty");
  });

  test("rejects incomplete check via defineTable", () => {
    expect(() =>
      defineTable({
        sqlName: "posts",
        columns: { age: number("age") },
        checks: (columns) => [check("incomplete_check").on(columns.age)],
      }),
    ).toThrow("Check incomplete_check requires .where(sql)");
  });
});

describe("check builder with defineTable", () => {
  test("rejects check on column not in table at snapshot", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        slug: string("slug").notNull(),
      },
      checks: () => [
        check("bad_check").on(string("missing_col")).where("missing_col > 1"),
      ],
    });

    expect(() => snapshotSchema({ posts })).toThrow(
      "Check bad_check references column missing_col which is not on table posts",
    );
  });

  test("rejects duplicate check names on one table but allows them across tables", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        age: number("age"),
        score: number("score"),
      },
      checks: (columns) => [
        check("dup_check").on(columns.age).where("age > 21"),
        check("dup_check").on(columns.score).where("score > 0"),
      ],
    });

    expect(() => snapshotSchema({ posts })).toThrow(
      "Duplicate check name dup_check on table posts",
    );

    const pages = defineTable({
      sqlName: "pages",
      columns: { age: number("age") },
      checks: (columns) => [
        check("age_check").on(columns.age).where("age > 0"),
      ],
    });
    const people = defineTable({
      sqlName: "people",
      columns: { age: number("age") },
      checks: (columns) => [
        check("age_check").on(columns.age).where("age > 0"),
      ],
    });

    expect(() => snapshotSchema({ pages, people })).not.toThrow();
  });
});
