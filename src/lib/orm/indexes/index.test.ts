import { describe, expect, test } from "bun:test";
import { string, uuid } from "../column/index.js";
import { snapshotSchema } from "../migrations/snapshot.js";
import { defineTable } from "../table/index.js";
import { index, uniqueIndex } from "./index.js";

describe("orm indexes", () => {
  test("index builder chains on and where", () => {
    const built = index("posts_author_idx")
      .on(uuid("author_id"), string("created_at"))
      .where("deleted_at IS NULL");

    expect(built.sqlName).toBe("posts_author_idx");
    expect(built.unique).toBe(false);
    expect(built.where).toBe("deleted_at IS NULL");
    expect(built.columns).toHaveLength(2);
    expect(built.columns[0]?.sqlName).toBe("author_id");
  });

  test("uniqueIndex sets unique and supports unique()", () => {
    const fromHelper = uniqueIndex("posts_slug_idx").on(string("slug"));
    const fromChain = index("posts_slug_idx").unique().on(string("slug"));

    expect(fromHelper.unique).toBe(true);
    expect(fromChain.unique).toBe(true);
    expect(
      uniqueIndex("posts_slug_idx").where("a").on(string("slug")).unique,
    ).toBe(true);
  });

  test("rejects empty column list", () => {
    expect(() => index("empty_idx").on()).toThrow(
      "Index empty_idx requires at least one column",
    );
  });

  test("rejects empty where clause", () => {
    expect(() => index("partial_idx").where("   ").on(string("slug"))).toThrow(
      "Index partial_idx where clause cannot be empty",
    );
  });

  test("supports where before on", () => {
    const built = index("partial_idx")
      .where("active = true")
      .on(string("status"));

    expect(built.where).toBe("active = true");
    expect(built.columns).toHaveLength(1);
    expect(built.columns[0]?.sqlName).toBe("status");
  });

  test("rejects empty where after on", () => {
    expect(() => index("partial_idx").on(string("slug")).where("   ")).toThrow(
      "Index partial_idx where clause cannot be empty",
    );
  });
});

describe("index builder with defineTable", () => {
  test("rejects index on column not in table at snapshot", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        slug: string("slug").notNull(),
      },
      indexes: () => [index("bad_idx").on(string("missing_col"))],
    });

    expect(() => snapshotSchema({ posts })).toThrow(
      "Index bad_idx references column missing_col which is not on table posts",
    );
  });

  test("rejects duplicate index names on same table at snapshot", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        slug: string("slug").notNull(),
        title: string("title").notNull(),
      },
      indexes: (columns) => [
        index("dup_idx").on(columns.slug),
        index("dup_idx").on(columns.title),
      ],
    });

    expect(() => snapshotSchema({ posts })).toThrow(
      "Duplicate index name dup_idx on table posts",
    );
  });

  test("rejects duplicate index names across tables in schema", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        slug: string("slug").notNull(),
      },
      indexes: (columns) => [index("shared_idx").on(columns.slug)],
    });
    const pages = defineTable({
      sqlName: "pages",
      columns: {
        slug: string("slug").notNull(),
      },
      indexes: (columns) => [index("shared_idx").on(columns.slug)],
    });

    expect(() => snapshotSchema({ posts, pages })).toThrow(
      "Duplicate index name shared_idx on tables posts and pages",
    );
  });
});
