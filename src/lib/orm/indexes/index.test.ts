import { describe, expect, test } from "bun:test";
import { string, uuid } from "../column/index.js";
import { snapshotSchema } from "../migrations/snapshot.js";
import { defineTable } from "../table/index.js";
import { index, uniqueIndex } from "./index.js";

describe("orm indexes", () => {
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

  test("builds a unique partial index when where comes before on", () => {
    const built = index("active_slug_idx")
      .unique()
      .where("deleted_at IS NULL")
      .on(string("slug"));

    expect(built.unique).toBe(true);
    expect(built.where).toBe("deleted_at IS NULL");
    expect(built.columns[0]?.sqlName).toBe("slug");
  });

  test("defineTable resolves indexes callback", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        authorId: uuid("author_id").notNull(),
        slug: string("slug").notNull(),
      },
      indexes: (columns) => [
        index("posts_author_idx").on(columns.authorId),
        uniqueIndex("posts_slug_idx").on(columns.slug),
      ],
    });

    expect(posts.indexes).toHaveLength(2);
    expect(posts.indexes?.[0]?.sqlName).toBe("posts_author_idx");
    expect(posts.indexes?.[1]?.unique).toBe(true);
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
});
