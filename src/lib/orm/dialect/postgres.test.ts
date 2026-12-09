import { describe, expect, test } from "bun:test";
import { many, one } from "../orm/index.js";
import { POSTGRES_SPEC } from "./postgres.js";
import { DialectQueryBuilder } from "./query-builder.js";
import { postsTable, usersTable } from "./test-fixtures.js";

describe("postgres dialect", () => {
  test("builds findMany with distinct using DISTINCT ON", () => {
    const builder = new DialectQueryBuilder({
      spec: POSTGRES_SPEC,
      table: postsTable,
      relations: {},
    });
    const query = builder.buildFindMany({
      distinct: ["title"],
      select: { id: true, title: true },
    });

    expect(query.statement).toBe(
      'SELECT DISTINCT ON ("title") "id" AS "id", "title" AS "title" FROM "posts"',
    );
    expect(query.params).toEqual([]);

    const ordered = builder.buildFindMany({
      distinct: ["title"],
      select: { id: true, title: true },
      orderBy: { title: "asc", id: "asc" },
    });

    expect(ordered.statement).toBe(
      'SELECT DISTINCT ON ("title") "id" AS "id", "title" AS "title" FROM "posts" ORDER BY "title" ASC, "id" ASC',
    );
    expect(() =>
      builder.buildFindMany({
        distinct: ["title"],
        orderBy: { id: "asc" },
      }),
    ).toThrow("orderBy must start with distinct columns (title)");
  });

  test("uses numbered placeholders and postgres offset syntax", () => {
    const builder = new DialectQueryBuilder({
      spec: POSTGRES_SPEC,
      table: usersTable,
      relations: {},
    });
    const createdAfter = new Date("2025-01-01T00:00:00.000Z");
    const query = builder.buildFindMany({
      where: {
        firstName: { startsWith: "Jo" },
        createdAt: { gte: createdAfter },
      },
      orderBy: { createdAt: "desc" },
      skip: 5,
    });

    expect(query.statement).toBe(
      'SELECT "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive" FROM "users" WHERE "first_name" LIKE $1 ESCAPE \'\\\' AND "created_at" >= $2 ORDER BY "created_at" DESC LIMIT ALL OFFSET $3',
    );
    expect(query.params).toEqual(["Jo%", createdAfter.toISOString(), 5]);
  });

  test("numbers placeholders through logical where clauses", () => {
    const builder = new DialectQueryBuilder({
      spec: POSTGRES_SPEC,
      table: usersTable,
      relations: {},
    });
    const createdAfter = new Date("2025-01-01T00:00:00.000Z");
    const query = builder.buildFindMany({
      where: {
        $or: [{ firstName: { startsWith: "Jo" } }, { isActive: false }],
        $not: { createdAt: { lt: createdAfter } },
      },
    });

    expect(query.statement).toBe(
      'SELECT "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive" FROM "users" WHERE (("first_name" LIKE $1 ESCAPE \'\\\') OR ("is_active" = $2)) AND NOT (("created_at" < $3))',
    );
    expect(query.params).toEqual(["Jo%", false, createdAfter.toISOString()]);
  });

  test("uses jsonb functions for hasMany and hasOne includes", () => {
    const usersBuilder = new DialectQueryBuilder({
      spec: POSTGRES_SPEC,
      table: usersTable,
      relations: { posts: many(() => postsTable) },
    });
    const postsBuilder = new DialectQueryBuilder({
      spec: POSTGRES_SPEC,
      table: postsTable,
      relations: { author: one("authorId", () => usersTable) },
    });

    expect(
      usersBuilder.buildFindMany({ include: { posts: true } }).statement,
    ).toBe(
      'SELECT "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive", COALESCE((SELECT jsonb_agg(jsonb_build_object(\'id\', posts__posts."id", \'title\', posts__posts."title", \'authorId\', posts__posts."author_id")) FROM "posts" AS posts__posts WHERE posts__posts."author_id" = "users"."id"), \'[]\'::jsonb) AS "posts" FROM "users"',
    );
    expect(
      postsBuilder.buildFindMany({ include: { author: true } }).statement,
    ).toBe(
      'SELECT "id" AS "id", "title" AS "title", "author_id" AS "authorId", (SELECT jsonb_build_object(\'id\', author__users."id", \'firstName\', author__users."first_name", \'createdAt\', author__users."created_at", \'isActive\', author__users."is_active") FROM "users" AS author__users WHERE author__users."id" = "posts"."author_id" LIMIT 1) AS "author" FROM "posts"',
    );
  });

  test("builds postgres statements for typical transaction operations", () => {
    const usersBuilder = new DialectQueryBuilder({
      spec: POSTGRES_SPEC,
      table: usersTable,
      relations: {},
    });
    const postsBuilder = new DialectQueryBuilder({
      spec: POSTGRES_SPEC,
      table: postsTable,
      relations: {},
    });

    const createUser = usersBuilder.buildCreate({
      data: {
        id: "u-1",
        firstName: "Alice",
        createdAt: new Date("2025-01-01T00:00:00.000Z"),
        isActive: true,
      },
    });
    const createPost = postsBuilder.buildCreate({
      data: {
        id: "p-1",
        title: "Hello",
        authorId: "u-1",
      },
    });
    const createManyPosts = postsBuilder.buildCreateMany({
      data: [
        { id: "p-1", title: "First", authorId: "u-1" },
        { id: "p-2", title: "Second", authorId: "u-1" },
      ],
    });
    const updateUser = usersBuilder.buildUpdate({
      where: { id: "u-1" },
      data: { firstName: "Alice Updated" },
    });
    const deleteUser = usersBuilder.buildDelete({
      where: { id: "u-1" },
    });

    expect(createUser.statement).toBe(
      'INSERT INTO "users" ("id", "first_name", "created_at", "is_active") VALUES ($1, $2, $3, $4) RETURNING "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive"',
    );
    expect(createPost.statement).toBe(
      'INSERT INTO "posts" ("id", "title", "author_id") VALUES ($1, $2, $3) RETURNING "id" AS "id", "title" AS "title", "author_id" AS "authorId"',
    );
    expect(createPost.params).toEqual(["p-1", "Hello", "u-1"]);
    expect(createManyPosts.statement).toBe(
      'INSERT INTO "posts" ("id", "title", "author_id") VALUES ($1, $2, $3), ($4, $5, $6) RETURNING "id" AS "id", "title" AS "title", "author_id" AS "authorId"',
    );
    expect(updateUser.statement).toBe(
      'UPDATE "users" SET "first_name" = $1 WHERE "id" = $2 RETURNING "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive"',
    );
    expect(updateUser.params).toEqual(["Alice Updated", "u-1"]);
    expect(deleteUser.statement).toBe(
      'DELETE FROM "users" WHERE "id" = $1 RETURNING "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive"',
    );
    expect(deleteUser.params).toEqual(["u-1"]);
  });
});
