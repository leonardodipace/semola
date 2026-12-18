import { describe, expect, test } from "bun:test";
import { string, uuid } from "../column/index.js";
import { many, manyToMany, one } from "../orm/index.js";
import { defineTable } from "../table/index.js";
import { includeBuilder } from "./include-builder.js";
import { PlaceholderGenerator } from "./placeholder.js";
import { SQLITE_SPEC } from "./sqlite.js";
import { postsTable, usersTable } from "./test-fixtures.js";

describe("include-builder", () => {
  test("builds nested include sql, params and descriptors, and skips disabled relations", () => {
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
          where: { $or: [{ title: "Hello" }, { title: "World" }] },
          include: { author: { where: { firstName: "Ada" } } },
          take: 2,
        },
      },
    });

    expect(include.sql).toContain("'author'");
    expect(include.sql).toContain("LIMIT ?");
    expect(include.sql).toContain(" OR ");
    expect(include.params).toEqual(["Ada", "Hello", "World", 2]);
    expect(include.descriptors[0]).toEqual(
      expect.objectContaining({ name: "posts", type: "hasMany" }),
    );
    expect(include.descriptors[0]?.nested?.[0]).toEqual(
      expect.objectContaining({ name: "author", type: "hasOne" }),
    );

    const disabled = includeBuilder.build({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      parentAlias: '"users"',
      relations: { posts: many(() => postsTable) },
      tableRelationsMap: new Map(),
      include: { posts: false },
    });

    expect(disabled).toEqual({
      sql: "",
      params: [],
      descriptors: [],
      joins: [],
    });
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

  test("throws for invalid hasOne foreign keys", () => {
    const profilesTable = defineTable({
      sqlName: "profiles",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        bio: string("bio").notNull(),
      },
    });

    expect(() =>
      includeBuilder.build({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        parentAlias: '"users"',
        relations: { profile: one("profileId", () => profilesTable) },
        tableRelationsMap: new Map(),
        include: { profile: true },
      }),
    ).toThrow("Missing hasOne foreign key column profileId on users");

    expect(() =>
      includeBuilder.build({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        parentAlias: '"users"',
        relations: { profile: one("firstName", () => profilesTable) },
        tableRelationsMap: new Map(),
        include: { profile: true },
      }),
    ).toThrow("Column firstName on users is not a foreign key");
  });

  test("quotes JSON keys as SQL string literals", () => {
    const notes = defineTable({
      sqlName: "notes",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        "owner's note": string("owner_note"),
        authorId: uuid("author_id").references(() => usersTable.columns.id),
      },
    });
    const include = includeBuilder.build({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      parentAlias: '"users"',
      relations: { notes: many(() => notes) },
      tableRelationsMap: new Map(),
      include: { notes: true },
    });

    expect(include.sql).toContain("'owner''s note', ");
  });

  test("throws for a many-to-many that uses one join column for both ends", () => {
    const follows = defineTable({
      sqlName: "follows",
      columns: {
        followerId: uuid("follower_id").references(() => usersTable.columns.id),
        followeeId: uuid("followee_id").references(() => usersTable.columns.id),
      },
    });

    expect(() =>
      includeBuilder.build({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        parentAlias: '"users"',
        relations: {
          following: manyToMany(() => usersTable, {
            through: () => follows,
            from: "followerId",
            to: "followerId",
          }),
        },
        tableRelationsMap: new Map(),
        include: { following: true },
      }),
    ).toThrow("Many-to-many on follows needs different from and to columns");
  });

  test("throws for unknown relation names", () => {
    expect(() =>
      includeBuilder.build({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        parentAlias: '"users"',
        relations: {},
        tableRelationsMap: new Map(),
        include: { posts: true },
      }),
    ).toThrow("Unknown relation posts on table users");
  });

  test("throws for unknown nested relation names", () => {
    expect(() =>
      includeBuilder.build({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        parentAlias: '"users"',
        relations: { posts: many(() => postsTable) },
        tableRelationsMap: new Map([[postsTable, {}]]),
        include: { posts: { include: { author: true } } },
      }),
    ).toThrow("Unknown relation author on table posts");
  });

  test("throws for unknown nested select keys", () => {
    expect(() =>
      includeBuilder.build({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        parentAlias: '"users"',
        relations: { posts: many(() => postsTable) },
        tableRelationsMap: new Map(),
        include: {
          posts: {
            select: {
              // @ts-expect-error runtime guard for invalid nested select key
              missing: true,
            },
          },
        },
      }),
    ).toThrow('Unknown select key "missing" on table posts');
  });

  test("throws for invalid include option shapes", () => {
    expect(() =>
      includeBuilder.build({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        parentAlias: '"users"',
        relations: { posts: many(() => postsTable) },
        tableRelationsMap: new Map(),
        include: {
          // @ts-expect-error invalid include shape
          posts: [],
        },
      }),
    ).toThrow("Invalid include options for relation posts on table users");
  });
});
