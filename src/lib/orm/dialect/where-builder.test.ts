import { describe, expect, test } from "bun:test";
import { array, enumType, json, jsonb, string, uuid } from "../column/index.js";
import { many } from "../orm/index.js";
import { defineTable } from "../table/index.js";
import { PlaceholderGenerator } from "./placeholder.js";
import { POSTGRES_SPEC } from "./postgres.js";
import { SQLITE_SPEC } from "./sqlite.js";
import { postsTable, usersTable } from "./test-fixtures.js";
import { WhereBuilder } from "./where-builder.js";

const eventsTable = defineTable({
  sqlName: "events",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    status: enumType("status", ["active", "inactive"]).notNull(),
    payload: json("payload").notNull(),
    meta: jsonb("meta").notNull(),
  },
});

describe("where-builder", () => {
  test("builds where operators with serialization and LIKE escaping", () => {
    const createdAfter = new Date("2025-01-01T00:00:00.000Z");
    const nextPlaceholder = new PlaceholderGenerator(SQLITE_SPEC).asFn();
    const where = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder,
      table: usersTable,
      where: {
        firstName: {
          startsWith: "A%_\\",
          endsWith: "z",
          contains: "da",
        },
        createdAt: { gt: createdAfter, gte: createdAfter },
      },
    });

    expect(where.sql).toBe(
      '"first_name" LIKE ? ESCAPE \'\\\' AND "first_name" LIKE ? ESCAPE \'\\\' AND "first_name" LIKE ? ESCAPE \'\\\' AND "created_at" > ? AND "created_at" >= ?',
    );
    expect(where.params).toEqual([
      "A\\%\\_\\\\%",
      "%z",
      "%da%",
      createdAfter.toISOString(),
      createdAfter.toISOString(),
    ]);
  });

  test("treats empty $or as unsatisfiable", () => {
    const where = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      where: {
        $or: [],
      },
    });

    expect(where.sql).toBe("(1 = 0)");
    expect(where.params).toEqual([]);
  });

  test("treats empty $and as a no-op", () => {
    const where = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      where: {
        $and: [],
      },
    });

    expect(where.sql).toBe("");
    expect(where.params).toEqual([]);
  });

  test("keeps params aligned when an $or branch is empty", () => {
    const where = WhereBuilder.from({
      spec: POSTGRES_SPEC,
      nextPlaceholder: new PlaceholderGenerator(POSTGRES_SPEC).asFn(),
      table: usersTable,
      where: {
        $or: [{ firstName: "Ada" }, {}],
        id: "u-1",
      },
    });

    expect(where.sql).toBe('(("first_name" = $1) OR (1 = 1)) AND "id" = $2');
    expect(where.params).toEqual(["Ada", "u-1"]);
  });

  test("negates each $not array entry separately", () => {
    const where = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      where: {
        $not: [{ id: "u-1" }, { isActive: false }],
      },
    });

    expect(where.sql).toBe('NOT (("id" = ?)) AND NOT (("is_active" = ?))');
    expect(where.params).toEqual(["u-1", false]);
  });

  test("builds logical where clauses with nested params in order", () => {
    const createdBefore = new Date("2025-02-01T00:00:00.000Z");
    const createdAfter = new Date("2025-01-01T00:00:00.000Z");
    const where = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      where: {
        firstName: { startsWith: "A" },
        $or: [{ firstName: { contains: "da" } }, { isActive: false }],
        $not: { createdAt: { lt: createdBefore } },
        $and: [{ id: "u-1" }, { createdAt: { gte: createdAfter } }],
      },
    });

    expect(where.sql).toBe(
      '"first_name" LIKE ? ESCAPE \'\\\' AND (("first_name" LIKE ? ESCAPE \'\\\') OR ("is_active" = ?)) AND NOT (("created_at" < ?)) AND (("id" = ?) AND ("created_at" >= ?))',
    );
    expect(where.params).toEqual([
      "A%",
      "%da%",
      false,
      createdBefore.toISOString(),
      "u-1",
      createdAfter.toISOString(),
    ]);
  });

  test("handles direct equality, null, JSON columns, and enum values", () => {
    const payload = [1, 2, 3];
    const meta = { type: "click" };
    const where = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: eventsTable,
      where: {
        status: "active",
        payload,
        meta: { equals: meta },
      },
    });

    expect(where.sql).toBe('"status" = ? AND "payload" = ? AND "meta" = ?');
    expect(where.params).toEqual([
      "active",
      JSON.stringify(payload),
      JSON.stringify(meta),
    ]);

    const nullWhere = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      where: {
        // @ts-expect-error runtime null guard
        firstName: null,
      },
    });

    expect(nullWhere.sql).toBe('"first_name" IS NULL');
    expect(nullWhere.params).toEqual([]);
  });

  test("rejects mode insensitive on operators without a case-insensitive form", () => {
    const build = (firstName: Record<string, unknown>) => {
      return WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        where: { firstName },
      });
    };

    expect(build({ equals: "ada", mode: "insensitive" }).sql).toContain(
      "lower(",
    );
    expect(() => build({ in: ["ada"], mode: "insensitive" })).toThrow(
      'mode "insensitive" does not apply to in',
    );
    expect(() => build({ between: ["a", "b"], mode: "insensitive" })).toThrow(
      'mode "insensitive" does not apply to between',
    );
    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        where: { id: { equals: "u-1", mode: "insensitive" } },
      }),
    ).toThrow('mode "insensitive" does not apply to uuid column id');

    const plans = defineTable({
      sqlName: "plans",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        tier: enumType("tier", ["free", "pro"], { pgType: "tier" }).notNull(),
      },
    });

    expect(() =>
      WhereBuilder.from({
        spec: POSTGRES_SPEC,
        nextPlaceholder: new PlaceholderGenerator(POSTGRES_SPEC).asFn(),
        table: plans,
        where: { tier: { equals: "pro", mode: "insensitive" } } as never,
      }),
    ).toThrow('mode "insensitive" does not apply to enum column tier');
  });

  test("requires a boolean isEmpty operand", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        tags: array(string("tags")).notNull(),
      },
    });
    const build = (isEmpty: unknown) => {
      return WhereBuilder.from({
        spec: POSTGRES_SPEC,
        nextPlaceholder: new PlaceholderGenerator(POSTGRES_SPEC).asFn(),
        table: posts,
        where: { tags: { isEmpty } } as never,
      });
    };

    expect(build(true).sql).toContain('"tags"');
    expect(() => build("yes")).toThrow(
      "Expected boolean for where operator: isEmpty for field tags",
    );
  });

  test("negates object-shaped json only through operators", () => {
    const settings = defineTable({
      sqlName: "settings",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        prefs: json<{ theme: string }>("prefs").notNull(),
        mixed: json<{ theme: string } | string>("mixed").notNull(),
      },
    });
    const where = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: settings,
      where: { prefs: { not: { equals: { theme: "dark" } } } },
    });

    expect(where.sql).toBe('NOT ("prefs" = ?)');
    expect(where.params).toEqual([JSON.stringify({ theme: "dark" })]);

    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: settings,
        // @ts-expect-error an object value would read as nested operators
        where: { prefs: { not: { theme: "dark" } } },
      }),
    ).toThrow("Unknown where operator");

    const mixed = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: settings,
      where: { mixed: { not: "dark" } },
    });

    expect(mixed.sql).toBe('"mixed" <> ?');
    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: settings,
        // @ts-expect-error object members of a mixed union negate through operators too
        where: { mixed: { not: { theme: "dark" } } },
      }),
    ).toThrow("Unknown where operator");
  });

  test("builds in and notIn for enum and json columns", () => {
    const payload = { type: "click" };
    const meta = { source: "web" };
    const where = WhereBuilder.from({
      spec: POSTGRES_SPEC,
      nextPlaceholder: new PlaceholderGenerator(POSTGRES_SPEC).asFn(),
      table: eventsTable,
      where: {
        status: { in: ["active", "inactive"], notIn: ["inactive"] },
        payload: { in: [payload] },
        meta: { notIn: [meta] },
      },
    });

    expect(where.sql).toBe(
      '"status" IN ($1, $2) AND "status" NOT IN ($3) AND "payload" IN ($4::text::jsonb) AND "meta" NOT IN ($5::text::jsonb)',
    );
    expect(where.params).toEqual([
      "active",
      "inactive",
      "inactive",
      JSON.stringify(payload),
      JSON.stringify(meta),
    ]);
  });

  test("treats empty in as unsatisfiable and empty notIn as a no-op", () => {
    const emptyIn = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      where: {
        id: { in: [] },
      },
    });

    expect(emptyIn.sql).toBe("(1 = 0)");
    expect(emptyIn.params).toEqual([]);

    const emptyNotIn = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      where: {
        id: { notIn: [] },
      },
    });

    expect(emptyNotIn.sql).toBe("");
    expect(emptyNotIn.params).toEqual([]);

    const combined = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      where: {
        id: "u-1",
        firstName: { notIn: [] },
      },
    });

    expect(combined.sql).toBe('"id" = ?');
    expect(combined.params).toEqual(["u-1"]);
  });

  test("rejects undefined operator operands and negates always-true operators to false", () => {
    const build = (firstName: Record<string, unknown>) => {
      return WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        where: { id: "u-1", firstName },
      });
    };

    expect(() => build({ equals: undefined })).toThrow(
      "Where operator equals for field firstName is undefined",
    );
    expect(() => build({ not: { in: undefined } })).toThrow(
      "Where operator in for field firstName is undefined",
    );

    const notNotIn = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      where: { firstName: { not: { notIn: [] } } },
    });

    expect(notNotIn.sql).toBe("(1 = 0)");
  });

  test("builds between operator with serialization", () => {
    const start = new Date("2025-01-01T00:00:00.000Z");
    const end = new Date("2025-12-31T23:59:59.999Z");
    const where = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      where: {
        createdAt: { between: [start, end] },
      },
    });

    expect(where.sql).toBe('"created_at" BETWEEN ? AND ?');
    expect(where.params).toEqual([start.toISOString(), end.toISOString()]);

    const postgres = WhereBuilder.from({
      spec: POSTGRES_SPEC,
      nextPlaceholder: new PlaceholderGenerator(POSTGRES_SPEC).asFn(),
      table: usersTable,
      where: { createdAt: { between: [start, end] } },
    });

    expect(postgres.sql).toBe('"created_at" BETWEEN $1 AND $2');
  });

  test("rejects unknown where keys and operators", () => {
    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        // @ts-expect-error invalid runtime key
        where: { nickname: "Ada" },
      }),
    ).toThrow('Unknown where key "nickname" on table users');

    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        where: {
          firstName: {
            // @ts-expect-error invalid runtime operator
            near: "Ada",
          },
        },
      }),
    ).toThrow("Unknown where operator: near for field firstName");
  });

  test("builds relation where filters with every, some, and none", () => {
    const postsRelations = { posts: many(() => postsTable) };
    const nextPlaceholder = new PlaceholderGenerator(SQLITE_SPEC).asFn();

    const everyWhere = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder,
      table: usersTable,
      relations: postsRelations,
      parentAlias: '"users"',
      where: {
        posts: { every: { title: "Published" } },
      },
    });

    expect(everyWhere.sql).toBe(
      'NOT EXISTS (SELECT 1 FROM "posts" AS "where0_posts__posts" WHERE "where0_posts__posts"."author_id" = "users"."id" AND NOT COALESCE(("title" = ?), (1 = 0)))',
    );
    expect(everyWhere.params).toEqual(["Published"]);

    const someWhere = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      relations: postsRelations,
      parentAlias: '"users"',
      where: {
        posts: { some: { title: "Hello" } },
      },
    });

    expect(someWhere.sql).toBe(
      'EXISTS (SELECT 1 FROM "posts" AS "where0_posts__posts" WHERE "where0_posts__posts"."author_id" = "users"."id" AND ("title" = ?))',
    );
    expect(someWhere.params).toEqual(["Hello"]);

    const noneWhere = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      relations: postsRelations,
      parentAlias: '"users"',
      where: {
        posts: { none: {} },
      },
    });

    expect(noneWhere.sql).toBe(
      'NOT EXISTS (SELECT 1 FROM "posts" AS "where0_posts__posts" WHERE "where0_posts__posts"."author_id" = "users"."id" AND ((1 = 1)))',
    );
    expect(noneWhere.params).toEqual([]);
  });

  test("prefers column filters when a relation shares the same key", () => {
    const itemsTable = defineTable({
      sqlName: "items",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        tags: json<string[]>("tags").notNull(),
      },
    });
    const tagsTable = defineTable({
      sqlName: "tags",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
        itemId: uuid("item_id")
          .notNull()
          .references(() => itemsTable.columns.id),
      },
    });
    const itemRelations = { tags: many(() => tagsTable) };

    const columnWhere = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: itemsTable,
      relations: itemRelations,
      parentAlias: '"items"',
      where: {
        tags: ["alpha", "beta"],
      },
    });

    expect(columnWhere.sql).toBe('"tags" = ?');
    expect(columnWhere.params).toEqual(['["alpha","beta"]']);

    const relationWhere = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: itemsTable,
      relations: itemRelations,
      parentAlias: '"items"',
      where: {
        tags: { some: { name: "alpha" } },
      },
    });

    expect(relationWhere.sql).toBe(
      'EXISTS (SELECT 1 FROM "tags" AS "where0_tags__tags" WHERE "where0_tags__tags"."item_id" = "items"."id" AND ("name" = ?))',
    );
    expect(relationWhere.params).toEqual(["alpha"]);
  });

  test("combines multiple relation where filters on the same relation", () => {
    const postsRelations = { posts: many(() => postsTable) };
    const where = WhereBuilder.from({
      spec: SQLITE_SPEC,
      nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      table: usersTable,
      relations: postsRelations,
      parentAlias: '"users"',
      where: {
        posts: {
          none: { title: "Spam" },
          every: { title: "Published" },
        },
      },
    });

    expect(where.sql).toBe(
      'NOT EXISTS (SELECT 1 FROM "posts" AS "where0_posts__posts" WHERE "where0_posts__posts"."author_id" = "users"."id" AND NOT COALESCE(("title" = ?), (1 = 0))) AND NOT EXISTS (SELECT 1 FROM "posts" AS "where0_posts__posts" WHERE "where0_posts__posts"."author_id" = "users"."id" AND ("title" = ?))',
    );
    expect(where.params).toEqual(["Published", "Spam"]);
  });

  test("rejects invalid relation where filters", () => {
    const postsRelations = { posts: many(() => postsTable) };

    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        relations: postsRelations,
        parentAlias: '"users"',
        where: {
          // @ts-expect-error relation filter must include a quantifier
          posts: {},
        },
      }),
    ).toThrow(
      "Relation where filter for posts must include at least one of every, some, none",
    );

    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        relations: postsRelations,
        parentAlias: '"users"',
        where: {
          posts: {
            some: { title: "Hello" },
            // @ts-expect-error unknown relation filter operator
            typo: { title: "Oops" },
          },
        },
      }),
    ).toThrow("Relation where filter for posts has unknown operators: typo");
  });

  test("rejects non-array operands for in and notIn", () => {
    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        where: {
          id: {
            // @ts-expect-error runtime guard
            in: "u-1",
          },
        },
      }),
    ).toThrow("Expected array for where operator: in for field id");

    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        where: {
          id: {
            // @ts-expect-error runtime guard
            notIn: "u-1",
          },
        },
      }),
    ).toThrow("Expected array for where operator: notIn for field id");
  });

  test("rejects invalid operands for between", () => {
    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        where: {
          createdAt: {
            // @ts-expect-error runtime guard
            between: "2025-01-01",
          },
        },
      }),
    ).toThrow("Expected array for where operator: between for field createdAt");

    const start = new Date("2025-01-01T00:00:00.000Z");
    const end = new Date("2025-12-31T23:59:59.999Z");

    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        where: {
          createdAt: {
            // @ts-expect-error runtime guard
            between: [start],
          },
        },
      }),
    ).toThrow(
      "Expected 2-element array for where operator: between for field createdAt",
    );

    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        where: {
          createdAt: {
            // @ts-expect-error runtime guard
            between: [start, end, start],
          },
        },
      }),
    ).toThrow(
      "Expected 2-element array for where operator: between for field createdAt",
    );
  });

  test("rejects invalid logical where values", () => {
    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        where: {
          // @ts-expect-error runtime guard
          $or: { id: "u-1" },
        },
      }),
    ).toThrow("$or where value must be an array");

    expect(() =>
      WhereBuilder.from({
        spec: SQLITE_SPEC,
        nextPlaceholder: new PlaceholderGenerator(SQLITE_SPEC).asFn(),
        table: usersTable,
        where: {
          $or: ["bad"],
        },
      }),
    ).toThrow("$or where value must contain object filters");
  });
});
