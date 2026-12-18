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
      'SELECT DISTINCT ON ("posts"."title") "id" AS "id", "title" AS "title" FROM "posts"',
    );
    expect(query.params).toEqual([]);

    const ordered = builder.buildFindMany({
      distinct: ["title"],
      select: { id: true, title: true },
      orderBy: { title: "asc", id: "asc" },
    });

    expect(ordered.statement).toBe(
      'SELECT DISTINCT ON ("posts"."title") "id" AS "id", "title" AS "title" FROM "posts" ORDER BY "posts"."title" ASC, "posts"."id" ASC',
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
      'SELECT "id" AS "id", "first_name" AS "firstName", "created_at"::text AS "createdAt", "is_active" AS "isActive" FROM "users" WHERE "first_name" LIKE $1 ESCAPE \'\\\' AND "created_at" >= $2 ORDER BY "users"."created_at" DESC LIMIT ALL OFFSET $3',
    );
    expect(query.params).toEqual(["Jo%", createdAfter.toISOString(), 5]);
  });

  test("uses jsonb subqueries for hasMany and LEFT JOIN LATERAL for hasOne includes", () => {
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
      'SELECT "id" AS "id", "first_name" AS "firstName", "created_at"::text AS "createdAt", "is_active" AS "isActive", COALESCE((SELECT jsonb_agg(jsonb_build_object(\'id\', "include0_posts__posts"."id", \'title\', "include0_posts__posts"."title", \'authorId\', "include0_posts__posts"."author_id")) FROM "posts" AS "include0_posts__posts" WHERE "include0_posts__posts"."author_id" = "users"."id"), \'[]\'::jsonb) AS "posts" FROM "users"',
    );
    expect(
      postsBuilder.buildFindMany({ include: { author: true } }).statement,
    ).toBe(
      'SELECT "posts"."id" AS "id", "posts"."title" AS "title", "posts"."author_id" AS "authorId", "join0_posts"."value" AS "author" FROM (SELECT * FROM "posts") AS "posts" LEFT JOIN LATERAL (SELECT json_build_object(\'id\', "include0_author__users"."id", \'firstName\', "include0_author__users"."first_name", \'createdAt\', "include0_author__users"."created_at", \'isActive\', "include0_author__users"."is_active") AS "value" FROM "users" AS "include0_author__users" WHERE "include0_author__users"."id" = "posts"."author_id" LIMIT 1) AS "join0_posts" ON true',
    );
  });

  test("numbers placeholders across returning mutations", () => {
    const builder = new DialectQueryBuilder({
      spec: POSTGRES_SPEC,
      table: usersTable,
      relations: { posts: many(() => postsTable) },
    });

    expect(
      builder.buildCreate({
        data: {
          id: "u-1",
          firstName: "Ada",
          createdAt: new Date("2025-01-01T00:00:00.000Z"),
          isActive: true,
        },
      }).statement,
    ).toBe(
      'INSERT INTO "users" ("id", "first_name", "created_at", "is_active") VALUES ($1, $2, $3, $4) RETURNING "id" AS "id", "first_name" AS "firstName", "created_at"::text AS "createdAt", "is_active" AS "isActive"',
    );

    const include = { posts: { where: { title: "Hello" } } };
    const update = builder.buildUpdate({
      where: { id: "u-1" },
      data: { firstName: "Grace" },
      include,
    });
    const remove = builder.buildDelete({ where: { id: "u-1" }, include });

    expect(update.statement).toContain(
      'UPDATE "users" SET "first_name" = $1 WHERE "id" = $2 RETURNING',
    );
    expect(update.params).toEqual(["Grace", "u-1", "Hello"]);
    expect(remove.statement).toContain('DELETE FROM "users" WHERE "id" = $1');
    expect(remove.params).toEqual(["u-1", "Hello"]);

    const createMany = builder.buildCreateMany({
      data: [
        { id: "u-1", firstName: "Ada", createdAt: new Date(0) },
        { id: "u-2", firstName: "Grace", createdAt: new Date(0) },
      ],
    });
    const updateMany = builder.buildUpdateMany({
      where: { isActive: false },
      data: { firstName: "Archived" },
    });

    expect(createMany.statement).toContain(
      "VALUES ($1, $2, $3, $4), ($5, $6, $7, $8)",
    );
    expect(updateMany.statement).toContain(
      'SET "first_name" = $1 WHERE "is_active" = $2',
    );
  });
});
