import { describe, expect, test } from "bun:test";
import { check } from "../checks/index.js";
import { date, number, string, uuid } from "../column/index.js";
import { index, uniqueIndex } from "../indexes/index.js";
import { snapshotSchema } from "../migrations/snapshot.js";
import { defineTable } from "./index.js";

describe("defineTable indexes", () => {
  test("resolves indexes callback with table columns", () => {
    const table = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id").notNull(),
        slug: string("slug").notNull(),
        createdAt: date("created_at").notNull(),
      },
      indexes: (columns) => [
        index("posts_author_created_idx").on(
          columns.authorId,
          columns.createdAt,
        ),
        uniqueIndex("posts_slug_idx").on(columns.slug),
        index("posts_active_author_idx")
          .on(columns.authorId)
          .where("deleted_at IS NULL"),
      ],
    });

    expect(table.indexes).toHaveLength(3);
    expect(table.indexes?.[0]?.sqlName).toBe("posts_author_created_idx");
    expect(table.indexes?.[1]?.unique).toBe(true);
    expect(table.indexes?.[2]?.where).toBe("deleted_at IS NULL");
  });

  test("rejects duplicate index names on same table at snapshot", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        slug: string("slug").notNull(),
        title: string("title").notNull(),
      },
      indexes: (columns) => [
        index("same_name").on(columns.slug),
        index("same_name").on(columns.title),
      ],
    });

    expect(() => snapshotSchema({ posts })).toThrow(
      "Duplicate index name same_name on table posts",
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

    expect(() => snapshotSchema({ posts, pages })).toThrow("shared_idx");
  });

  test("rejects index referencing column outside table at snapshot", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        slug: string("slug").notNull(),
      },
      indexes: () => [index("bad_idx").on(string("author_id"))],
    });

    expect(() => snapshotSchema({ posts })).toThrow(
      "Index bad_idx references column author_id which is not on table posts",
    );
  });
});

describe("defineTable checks", () => {
  test("resolves checks callback with table columns", () => {
    const table = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        age: number("age"),
        startedAt: date("started_at").notNull(),
        endedAt: date("ended_at").nullable(),
      },
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
        check("posts_dates_check")
          .on(columns.startedAt, columns.endedAt)
          .where("started_at < ended_at"),
      ],
    });

    expect(table.checks).toHaveLength(2);
    expect(table.checks?.[0]?.sqlName).toBe("posts_age_check");
    expect(table.checks?.[1]?.expression).toBe("started_at < ended_at");
  });

  test("allows duplicate check names across tables in schema", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        age: number("age"),
      },
      checks: (columns) => [
        check("shared_check").on(columns.age).where("age > 21"),
      ],
    });
    const pages = defineTable({
      sqlName: "pages",
      columns: {
        age: number("age"),
      },
      checks: (columns) => [
        check("shared_check").on(columns.age).where("age > 18"),
      ],
    });

    const snapshot = snapshotSchema({ posts, pages });

    expect(snapshot.tables.posts?.checks.shared_check?.expression).toBe(
      "age > 21",
    );
    expect(snapshot.tables.pages?.checks.shared_check?.expression).toBe(
      "age > 18",
    );
  });
});
