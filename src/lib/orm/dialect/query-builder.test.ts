import { describe, expect, test } from "bun:test";
import { json, string, uuid } from "../column/index.js";
import { many } from "../orm/index.js";
import { defineTable } from "../table/index.js";
import { DialectQueryBuilder } from "./query-builder.js";
import { SQLITE_SPEC } from "./sqlite.js";
import { postsTable, usersTable } from "./test-fixtures.js";

describe("DialectQueryBuilder", () => {
  test("builds findMany with select, include, where, order, and pagination", () => {
    const builder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table: usersTable,
      relations: { posts: many(() => postsTable) },
    });
    const createdAfter = new Date("2025-01-01T00:00:00.000Z");
    const query = builder.buildFindMany({
      select: { id: true, firstName: true },
      include: { posts: { where: { title: "Hello" } } },
      where: {
        firstName: { startsWith: "A" },
        createdAt: { gte: createdAfter },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
      skip: 5,
    });

    expect(query.statement).toBe(
      'SELECT "id" AS "id", "first_name" AS "firstName", COALESCE((SELECT json_group_array(json_object(\'id\', "include0_posts__posts"."id", \'title\', "include0_posts__posts"."title", \'authorId\', "include0_posts__posts"."author_id")) FROM "posts" AS "include0_posts__posts" WHERE "include0_posts__posts"."author_id" = "users"."id" AND "title" = ?), \'[]\') AS "posts" FROM "users" WHERE "first_name" LIKE ? ESCAPE \'\\\' AND "created_at" >= ? ORDER BY "users"."created_at" DESC LIMIT ? OFFSET ?',
    );
    expect(query.params).toEqual([
      "Hello",
      "A%",
      createdAfter.toISOString(),
      10,
      5,
    ]);
  });

  test("builds findMany with relation where filters", () => {
    const builder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table: usersTable,
      relations: { posts: many(() => postsTable) },
    });
    const query = builder.buildFindMany({
      where: {
        posts: { none: {} },
        isActive: true,
      },
    });

    expect(query.statement).toBe(
      'SELECT "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive" FROM "users" WHERE NOT EXISTS (SELECT 1 FROM "posts" AS "where0_posts__posts" WHERE "where0_posts__posts"."author_id" = "users"."id" AND ((1 = 1))) AND "is_active" = ?',
    );
    expect(query.params).toEqual([true]);
  });

  test("builds findMany with distinct", () => {
    const builder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table: postsTable,
      relations: {},
    });
    const query = builder.buildFindMany({
      distinct: ["title"],
      select: { id: true, title: true },
    });

    expect(query.statement).toBe(
      'SELECT "id" AS "id", "title" AS "title" FROM "posts" GROUP BY "posts"."title"',
    );
    expect(query.params).toEqual([]);
    expect(
      builder.buildFindMany({
        distinct: ["title"],
        select: { id: true, title: true },
        orderBy: { id: "asc" },
      }).statement,
    ).toBe(
      'SELECT "id" AS "id", "title" AS "title" FROM "posts" GROUP BY "posts"."title" ORDER BY "posts"."id" ASC',
    );
    expect(() =>
      builder.buildFindMany({
        // @ts-expect-error invalid runtime key
        distinct: ["missing"],
      }),
    ).toThrow('Unknown distinct key "missing" on table posts');
  });

  test("builds findMany with cursor, skip, and negative take, and single-row finds", () => {
    const builder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table: usersTable,
      relations: {},
    });
    const forward = builder.buildFindMany({
      cursor: { id: "u-2" },
      orderBy: { id: "asc" },
      take: 10,
      skip: 1,
    });
    const backward = builder.buildFindMany({
      cursor: { id: "u-2" },
      orderBy: { id: "asc" },
      take: -5,
    });
    const negativeOnly = builder.buildFindMany({
      take: -3,
    });

    expect(forward.statement).toBe(
      'SELECT "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive" FROM "users" WHERE "id" >= ? ORDER BY "users"."id" ASC LIMIT ? OFFSET ?',
    );
    expect(forward.params).toEqual(["u-2", 10, 1]);
    expect(backward.statement).toBe(
      'SELECT "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive" FROM "users" WHERE "id" <= ? ORDER BY "users"."id" DESC LIMIT ?',
    );
    expect(backward.params).toEqual(["u-2", 5]);
    expect(negativeOnly.statement).toBe(
      'SELECT "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive" FROM "users" ORDER BY "users"."id" DESC LIMIT ?',
    );
    expect(negativeOnly.params).toEqual([3]);

    const unique = builder.buildFindUnique({ where: { id: "u-1" } });
    const first = builder.buildFindFirst({ where: { firstName: "Ada" } });

    expect(unique.statement).toEndWith('FROM "users" WHERE "id" = ? LIMIT 1');
    expect(first.statement).toEndWith('WHERE "first_name" = ? LIMIT ?');
    expect(first.params).toEqual(["Ada", 1]);
    expect(() =>
      builder.buildFindMany({
        cursor: { id: "u-2" },
        orderBy: { firstName: "asc" },
        take: 2,
      }),
    ).toThrow('orderBy must include cursor key "id" on table users');
    expect(() =>
      builder.buildFindMany({
        cursor: { id: "u-2" },
        orderBy: { id: "asc", firstName: "asc" },
        take: 2,
      }),
    ).toThrow(
      "cursor pagination requires a single-column orderBy on table users",
    );
  });

  test("allows * only in COUNT aggregates", () => {
    const builder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table: usersTable,
      relations: {},
    });

    expect(builder.buildAggregate({ _count: true }).statement).toContain(
      "COUNT(*)",
    );
    expect(
      builder.buildAggregate({ _count: { id: true } }).statement,
    ).toContain('COUNT("id")');
    expect(() => builder.buildAggregate({ _sum: true } as never)).toThrow(
      "_sum needs column names on table users",
    );
    expect(() => {
      return builder.buildAggregate({ _max: { _all: true } } as never);
    }).toThrow("_max needs column names on table users");
    expect(() => {
      return builder.buildAggregate({ _summ: { firstName: true } } as never);
    }).toThrow("Unknown aggregate _summ on table users");
    expect(() => {
      return builder.buildAggregate({ _sum: { firstName: true } } as never);
    }).toThrow("_sum does not apply to string column firstName");
    expect(() => {
      return builder.buildAggregate({ _max: { isActive: true } } as never);
    }).toThrow("_max does not apply to boolean column isActive");
    expect(
      builder.buildGroupBy({
        by: ["firstName"],
        _count: true,
        orderBy: { firstName: "asc" },
      }).statement,
    ).toContain('ORDER BY "users"."first_name" ASC');

    const events = defineTable({
      sqlName: "events",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        payload: json("payload"),
      },
    });
    const eventsBuilder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table: events,
      relations: {},
    });

    expect(() =>
      eventsBuilder.buildGroupBy({ by: ["payload"], _count: true } as never),
    ).toThrow("groupBy does not apply to json column payload");
  });

  test("upsert requires create to repeat every unique key in where", () => {
    const accounts = defineTable({
      sqlName: "accounts",
      columns: {
        id: string("id").primaryKey().notNull(),
        email: string("email").unique().notNull(),
      },
    });
    const builder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table: accounts,
      relations: {},
    });

    expect(() =>
      builder.buildUpsert({
        where: { id: "a", email: "a@x.io" } as never,
        create: { id: "a", email: "b@x.io" },
        update: {},
      }),
    ).toThrow("upsert create.email must equal where.email on table accounts");
  });

  test("upserts on every column of a key declared with several .primaryKey() columns", () => {
    const links = defineTable({
      sqlName: "links",
      columns: {
        a: string("a").primaryKey().notNull(),
        b: string("b").primaryKey().notNull(),
        label: string("label").notNull(),
      },
    });
    const builder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table: links,
      relations: {},
    });
    const upsert = builder.buildUpsert({
      where: { a: "x", b: "y" },
      create: { a: "x", b: "y", label: "new" },
      update: { label: "changed" },
    });

    expect(upsert.statement).toContain('ON CONFLICT ("a", "b")');
    expect(() => {
      // @ts-expect-error one column of a composite key is not unique
      return builder.buildFindUnique({ where: { a: "x" } });
    }).toThrow(
      "findUnique where must include at least one unique or primary key column",
    );
  });

  test("accepts a single-column table-level key as a cursor", () => {
    const tags = defineTable({
      sqlName: "tags",
      columns: { slug: string("slug").notNull() },
      primaryKey: (columns) => [columns.slug],
    });
    const builder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table: tags,
      relations: {},
    });
    const page = builder.buildFindMany({
      cursor: { slug: "b" },
      orderBy: { slug: "asc" },
    });

    expect(page.statement).toContain('WHERE "slug" >= ?');
  });

  test("omits bound values for unspecified dbDefault columns", () => {
    const table = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        role: string("role").notNull().dbDefault("member"),
      },
    });
    const builder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table,
      relations: {},
    });
    const query = builder.buildCreate({
      data: { id: "u-1" },
    });

    expect(query.statement).toBe(
      'INSERT INTO "users" ("id", "role") VALUES (?, \'member\') RETURNING "id" AS "id", "role" AS "role"',
    );
    expect(query.params).toEqual(["u-1"]);
  });

  test("builds createMany, updateMany, and deleteMany", () => {
    const builder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table: usersTable,
      relations: {},
    });

    expect(
      builder.buildCreateMany({
        data: [
          {
            id: "u-1",
            firstName: "Ada",
            createdAt: new Date("2025-01-01T00:00:00.000Z"),
            isActive: true,
          },
          {
            id: "u-2",
            firstName: "Grace",
            createdAt: new Date("2025-02-01T00:00:00.000Z"),
            isActive: false,
          },
        ],
      }).statement,
    ).toBe(
      'INSERT INTO "users" ("id", "first_name", "created_at", "is_active") VALUES (?, ?, ?, ?), (?, ?, ?, ?) RETURNING "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive"',
    );
    expect(
      builder.buildUpdateMany({
        where: { isActive: false },
        data: { firstName: "Unknown" },
      }).statement,
    ).toBe(
      'UPDATE "users" SET "first_name" = ? WHERE "is_active" = ? RETURNING "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive"',
    );
    expect(
      builder.buildDeleteMany({ where: { isActive: false } }).statement,
    ).toBe(
      'DELETE FROM "users" WHERE "is_active" = ? RETURNING "id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive"',
    );
  });

  test("rejects empty mutation payloads", () => {
    const builder = new DialectQueryBuilder({
      spec: SQLITE_SPEC,
      table: usersTable,
      relations: {},
    });

    expect(() =>
      builder.buildUpdate({
        where: { id: "u-1" },
        data: {},
      }),
    ).toThrow("update requires at least one field in data");
    expect(() => builder.buildUpdateMany({ data: {} })).toThrow(
      "updateMany requires at least one field in data",
    );
  });
});
