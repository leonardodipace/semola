import { describe, expect, test } from "bun:test";
import { string, uuid } from "../column/index.js";
import { many, one } from "../orm/index.js";
import { defineTable } from "../table/index.js";
import { includeBuilder } from "./include-builder.js";
import { PlaceholderGenerator } from "./placeholder.js";
import { SQLITE_SPEC } from "./sqlite.js";
import { postsTable, usersTable } from "./test-fixtures.js";

describe("include-builder", () => {
  test("builds hasMany include SQL and descriptors", () => {
    const include = includeBuilder.build({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      parentAlias: '"users"',
      relations: { posts: many(() => postsTable) },
      tableRelationsMap: new Map(),
      include: { posts: true },
    });

    expect(include.sql).toBe(
      'COALESCE((SELECT json_group_array(json_object(\'id\', posts__posts."id", \'title\', posts__posts."title", \'authorId\', posts__posts."author_id")) FROM "posts" AS posts__posts WHERE posts__posts."author_id" = "users"."id"), \'[]\') AS "posts"',
    );
    expect(include.params).toEqual([]);
    expect(include.descriptors).toEqual([
      expect.objectContaining({ name: "posts", type: "hasMany" }),
    ]);
  });

  test("builds nested include params before relation where params", () => {
    const postsRelations = { author: one("authorId", () => usersTable) };
    const include = includeBuilder.build({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      parentAlias: '"users"',
      relations: { posts: many(() => postsTable) },
      tableRelationsMap: new Map([[postsTable, postsRelations]]),
      include: {
        posts: {
          where: { title: "Hello" },
          include: { author: { where: { firstName: "Ada" } } },
          take: 2,
        },
      },
    });

    expect(include.sql).toContain("'author'");
    expect(include.sql).toContain("LIMIT ?");
    expect(include.params).toEqual(["Ada", "Hello", 2]);
    expect(include.descriptors[0]?.nested?.[0]).toEqual(
      expect.objectContaining({ name: "author", type: "hasOne" }),
    );
  });

  test("throws for missing or ambiguous hasMany foreign keys", () => {
    const commentsTable = defineTable({
      sqlName: "comments",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        body: string("body").notNull(),
      },
    });
    const membershipsTable = defineTable({
      sqlName: "memberships",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        memberId: uuid("member_id").references(() => usersTable.columns.id),
        ownerId: uuid("owner_id").references(() => usersTable.columns.id),
      },
    });

    expect(() =>
      includeBuilder.build({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        parentAlias: '"users"',
        relations: { comments: many(() => commentsTable) },
        tableRelationsMap: new Map(),
        include: { comments: true },
      }),
    ).toThrow("Missing hasMany foreign key from comments to users");

    expect(() =>
      includeBuilder.build({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        parentAlias: '"users"',
        relations: { memberships: many(() => membershipsTable) },
        tableRelationsMap: new Map(),
        include: { memberships: true },
      }),
    ).toThrow("Ambiguous hasMany foreign key from memberships to users");
  });
});
