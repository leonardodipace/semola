import { describe, expect, expectTypeOf, test } from "bun:test";
import { boolean, enumType, number, string, uuid } from "../column/index.js";
import { defineTable } from "../table/index.js";
import type { Table } from "../table/types.js";
import { createOrm, many, one } from "./index.js";
import type { TableClient, TableWhere } from "./types.js";

const usersTable = defineTable({
  sqlName: "users",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    name: string("name").notNull(),
    email: string("email").notNull().unique(),
  },
});

describe("table client types", () => {
  test("one() foreign key must be a column on the source table", async () => {
    const profilesTable = defineTable({
      sqlName: "profiles",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        userId: uuid("user_id").notNull(),
      },
    });

    const ormA = createOrm({
      client: new Bun.SQL(":memory:"),
      tables: { users: usersTable, profiles: profilesTable },
      relations: {
        profiles: {
          user: one("userId", () => usersTable),
        },
      },
    });

    const ormB = createOrm({
      client: new Bun.SQL(":memory:"),
      tables: { users: usersTable, profiles: profilesTable },
      relations: {
        profiles: {
          // @ts-expect-error "badKey" is not a column on profilesTable
          user: one("badKey", () => usersTable),
        },
      },
    });

    await ormA.$raw.close();
    await ormB.$raw.close();
  });

  test("findUnique types only accept a single unique key", async () => {
    const orm = createOrm({
      client: new Bun.SQL(":memory:"),
      tables: {
        users: usersTable,
      },
    });

    const acceptFindUniqueOptions = <TOptions>(_options: TOptions) => {
      return undefined;
    };

    acceptFindUniqueOptions<Parameters<typeof orm.users.findUnique>[0]>({
      where: {
        id: "user-1",
      },
    });

    acceptFindUniqueOptions<Parameters<typeof orm.users.findUnique>[0]>({
      where: {
        email: "john@example.com",
      },
    });

    const invalidByName: Parameters<typeof orm.users.findUnique>[0] = {
      // @ts-expect-error
      where: {
        name: "John",
      },
    };

    expect(invalidByName).toBeDefined();

    const invalidByManyKeys: Parameters<typeof orm.users.findUnique>[0] = {
      // @ts-expect-error
      where: {
        id: "user-1",
        email: "john@example.com",
      },
    };

    expect(invalidByManyKeys).toBeDefined();

    const invalidByOperator: Parameters<typeof orm.users.findUnique>[0] = {
      where: {
        // @ts-expect-error
        id: {
          endsWith: "user-1",
        },
      },
    };

    expect(invalidByOperator).toBeDefined();

    const invalidByEqualsObject: Parameters<typeof orm.users.findUnique>[0] = {
      where: {
        // @ts-expect-error
        id: {
          equals: "user-1",
        },
      },
    };

    expect(invalidByEqualsObject).toBeDefined();

    const validWithGuard: Parameters<typeof orm.users.findUnique>[0] = {
      where: {
        id: "user-1",
        name: "John",
      },
    };

    expect(validWithGuard).toBeDefined();

    await orm.$raw.close();
  });

  test("findMany cursor accepts unique keys and rejects non-unique", async () => {
    const orm = createOrm({
      client: new Bun.SQL(":memory:"),
      tables: {
        users: usersTable,
      },
    });

    const acceptFindManyOptions = <TOptions>(_options: TOptions) => {
      return undefined;
    };

    acceptFindManyOptions<Parameters<typeof orm.users.findMany>[0]>({
      cursor: { id: "user-1" },
      orderBy: { id: "asc" },
      take: 10,
      skip: 1,
    });

    acceptFindManyOptions<Parameters<typeof orm.users.findMany>[0]>({
      cursor: { email: "ada@example.com" },
      orderBy: { email: "asc" },
      take: -5,
    });

    const invalidCursor: Parameters<typeof orm.users.findMany>[0] = {
      // @ts-expect-error
      cursor: { name: "Ada" },
    };

    const invalidFindFirstCursor: Parameters<typeof orm.users.findFirst>[0] = {
      // @ts-expect-error
      cursor: { id: "user-1" },
    };

    acceptFindManyOptions<Parameters<typeof orm.users.findMany>[0]>({
      distinct: ["name", "email"],
      select: { name: true, email: true },
    });

    const invalidDistinct: Parameters<typeof orm.users.findMany>[0] = {
      // @ts-expect-error
      distinct: ["missing"],
    };

    expect(invalidCursor).toBeDefined();
    expect(invalidFindFirstCursor).toBeDefined();
    expect(invalidDistinct).toBeDefined();

    await orm.$raw.close();
  });

  test("enumType enforces literal values and equals-only where operators", async () => {
    const table = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        status: enumType("status", ["active", "inactive"]).notNull(),
      },
    });

    const orm = createOrm({
      client: new Bun.SQL(":memory:"),
      tables: {
        users: table,
      },
    });

    const acceptCreateOptions = <TOptions>(_options: TOptions) => {
      return undefined;
    };

    acceptCreateOptions<Parameters<typeof orm.users.create>[0]>({
      data: {
        id: "user-1",
        status: "active",
      },
    });

    const invalidCreate: Parameters<typeof orm.users.create>[0] = {
      data: {
        id: "user-1",
        // @ts-expect-error status only accepts active or inactive
        status: "pending",
      },
    };

    expect(invalidCreate).toBeDefined();

    const invalidWhereValue: Parameters<typeof orm.users.findMany>[0] = {
      where: {
        // @ts-expect-error status only accepts active or inactive
        status: "pending",
      },
    };

    expect(invalidWhereValue).toBeDefined();

    const invalidWhereOperator: Parameters<typeof orm.users.findMany>[0] = {
      where: {
        status: {
          // @ts-expect-error enumType supports equals, in, and notIn only
          startsWith: "a",
        },
      },
    };

    expect(invalidWhereOperator).toBeDefined();

    const invalidBetweenOnEnum: Parameters<typeof orm.users.findMany>[0] = {
      where: {
        status: {
          // @ts-expect-error enumType does not support between
          between: ["active", "inactive"],
        },
      },
    };

    expect(invalidBetweenOnEnum).toBeDefined();

    acceptCreateOptions<Parameters<typeof orm.users.findMany>[0]>({
      where: {
        status: { in: ["active", "inactive"] },
      },
    });

    acceptCreateOptions<Parameters<typeof orm.users.findMany>[0]>({
      where: {
        status: { notIn: ["inactive"] },
      },
    });

    const invalidInValue: Parameters<typeof orm.users.findMany>[0] = {
      where: {
        status: {
          in: [
            // @ts-expect-error status only accepts active or inactive
            "pending",
          ],
        },
      },
    };

    expect(invalidInValue).toBeDefined();

    await orm.$raw.close();
  });

  test("create requires non-nullable fields without defaults", async () => {
    const table = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id")
          .primaryKey()
          .notNull()
          .default(() => "auto-id"),
        name: string("name").notNull(),
        nickname: string("nickname").nullable(),
      },
    });

    const orm = createOrm({
      client: new Bun.SQL(":memory:"),
      tables: {
        users: table,
      },
    });

    const acceptCreateOptions = <TOptions>(_options: TOptions) => {
      return undefined;
    };

    acceptCreateOptions<Parameters<typeof orm.users.create>[0]>({
      data: {
        name: "John",
      },
    });

    acceptCreateOptions<Parameters<typeof orm.users.create>[0]>({
      data: {
        id: "x",
        name: "John",
        nickname: null,
      },
    });

    const missingRequired: Parameters<typeof orm.users.create>[0] = {
      // @ts-expect-error name is required
      data: {
        id: "x",
      },
    };

    expect(missingRequired).toBeDefined();

    await orm.$raw.close();
  });
});

describe("relation where filters", () => {
  const postsTable = defineTable({
    sqlName: "posts",
    columns: {
      id: uuid("id").primaryKey().notNull(),
      title: string("title").notNull(),
      published: boolean("published")
        .notNull()
        .default(() => false),
      views: number("views")
        .notNull()
        .default(() => 0),
      authorId: uuid("author_id")
        .notNull()
        .references(() => usersTable.columns.id),
    },
  });

  const createOrmWithPosts = () =>
    createOrm({
      client: new Bun.SQL(":memory:"),
      tables: { users: usersTable, posts: postsTable },
      relations: {
        users: { posts: many(() => postsTable) },
      },
    });

  test("relation where filters are typed on findMany", async () => {
    const orm = createOrmWithPosts();

    const valid: Parameters<typeof orm.users.findMany>[0] = {
      where: {
        posts: { none: { published: false } },
      },
    };

    const validBetween: Parameters<typeof orm.users.findMany>[0] = {
      where: {
        posts: { some: { views: { between: [100, 500] } } },
      },
    };

    const invalidRelation: Parameters<typeof orm.users.findMany>[0] = {
      where: {
        // @ts-expect-error tasks is not a relation on users
        tasks: { some: {} },
      },
    };

    const invalidFilter: Parameters<typeof orm.users.findMany>[0] = {
      where: {
        posts: {
          // @ts-expect-error views is not a column on users
          views: { gt: 1 },
        },
      },
    };

    const invalidBetweenValue: Parameters<typeof orm.users.findMany>[0] = {
      where: {
        posts: {
          some: {
            views: {
              between: [
                // @ts-expect-error views is a number column
                "100",
                500,
              ],
            },
          },
        },
      },
    };

    expect(valid).toBeDefined();
    expect(validBetween).toBeDefined();
    expect(invalidRelation).toBeDefined();
    expect(invalidFilter).toBeDefined();
    expect(invalidBetweenValue).toBeDefined();

    await orm.$raw.close();
  });
});

describe("nested include options", () => {
  const authoredPostsTable = defineTable({
    sqlName: "posts",
    columns: {
      id: uuid("id").primaryKey().notNull(),
      title: string("title").notNull(),
      content: string("content").notNull(),
      userId: uuid("user_id")
        .notNull()
        .references(() => usersTable.columns.id),
    },
  });

  const createOrmWithPosts = () =>
    createOrm({
      client: new Bun.SQL(":memory:"),
      tables: { users: usersTable, posts: authoredPostsTable },
      relations: {
        users: { posts: many(() => authoredPostsTable) },
        posts: { author: one("userId", () => usersTable) },
      },
    });

  test("nested include options accept valid types and reject invalid ones", async () => {
    const orm = createOrmWithPosts();

    const _valid: Parameters<typeof orm.users.findMany>[0] = {
      where: {
        $and: [{ name: { contains: "Jo" } }],
      },
      include: {
        posts: {
          where: {
            $or: [{ title: "Hello" }, { content: { contains: "World" } }],
          },
          orderBy: { title: "asc" },
          take: 5,
          skip: 0,
          select: { id: true, title: true },
        },
      },
    };

    const _invalidWhere: Parameters<typeof orm.users.findMany>[0] = {
      include: {
        posts: {
          where: {
            $or: [
              {
                // @ts-expect-error "badCol" is not a column on posts
                badCol: "x",
              },
            ],
          },
        },
      },
    };

    const _invalidOrderDir: Parameters<typeof orm.users.findMany>[0] = {
      include: {
        posts: {
          orderBy: {
            // @ts-expect-error invalid direction
            title: "badDir",
          },
        },
      },
    };

    expect(_valid).toBeDefined();
    expect(_invalidWhere).toBeDefined();
    expect(_invalidOrderDir).toBeDefined();
    await orm.$raw.close();
  });

  test("select on depth-3 nested include narrows type correctly", async () => {
    const orm = createOrmWithPosts();

    // "author.posts" with select - type must only contain selected columns.
    // Before the fix, the intersection `TIncludeValue & { select?: TableSelect<T> }`
    // added all optional columns, so keyof picked up id, title, content, userId.
    const _typed: Parameters<typeof orm.users.findMany>[0] = {
      include: {
        posts: {
          include: {
            author: {
              include: {
                posts: { select: { title: true, content: true } },
              },
            },
          },
        },
      },
    };

    type AuthorPosts = NonNullable<
      ReturnType<typeof orm.users.findMany> extends Promise<infer U>
        ? U extends Array<infer Row>
          ? Row extends { posts: Array<infer Post> }
            ? Post extends { author: infer Author | null }
              ? Author extends { posts: Array<infer AuthorPost> }
                ? AuthorPost
                : never
              : never
            : never
          : never
        : never
    >;

    // AuthorPosts should only have title and content, not id or userId.
    // @ts-expect-error id should not exist when select: { title, content }
    const _badId: AuthorPosts = { id: "", title: "", content: "" };

    expect(_typed).toBeDefined();
    expect(_badId).toBeDefined();
    await orm.$raw.close();
  });
});

describe("unknown keys in method calls", () => {
  const authorsTable = defineTable({
    sqlName: "authors",
    columns: {
      id: uuid("id").primaryKey(),
      name: string("name").notNull(),
      nickname: string("nickname"),
      done: boolean("done").dbDefault(false),
    },
  });

  const booksTable = defineTable({
    sqlName: "books",
    columns: {
      id: uuid("id").primaryKey(),
      title: string("title").notNull(),
      authorId: uuid("author_id").notNull(),
    },
  });

  const tagsTable = defineTable({
    sqlName: "tags",
    columns: {
      email: string("email").notNull(),
      bread: string("bread").notNull(),
    },
  });

  const tables = { authors: authorsTable, books: booksTable, tags: tagsTable };
  const plain = createOrm({ client: new Bun.SQL(":memory:"), tables });
  const related = createOrm({
    client: new Bun.SQL(":memory:"),
    tables,
    relations: {
      authors: { books: many(() => booksTable) },
      books: { author: one("authorId", () => authorsTable) },
    },
  });

  type AuthorWhere = TableWhere<typeof authorsTable>;

  // Never executed: only real calls, not Parameters<>, go through the generic signatures.
  const typeCheckOnly = (calls: () => unknown) => {
    expect(calls).toBeFunction();
  };

  test("where rejects unknown columns without relations", () => {
    typeCheckOnly(() => [
      // @ts-expect-error unknown column
      plain.authors.findMany({ where: { dnoe: false } }),
      // @ts-expect-error unknown column
      plain.authors.findMany({ where: { done: false, dnoe: false } }),
      // @ts-expect-error unknown column
      plain.authors.findFirst({ where: { dnoe: false } }),
      // @ts-expect-error unknown column
      plain.authors.findUnique({ where: { id: "a", dnoe: false } }),
      // @ts-expect-error unknown column
      plain.authors.update({ where: { id: "a", dnoe: false }, data: {} }),
      // @ts-expect-error unknown column
      plain.authors.delete({ where: { id: "a", dnoe: false } }),
      // @ts-expect-error unknown column
      plain.authors.updateMany({ where: { dnoe: false }, data: {} }),
      // @ts-expect-error unknown column
      plain.authors.deleteMany({ where: { dnoe: false } }),
      // @ts-expect-error unknown column
      plain.$transaction((tx) => tx.authors.findMany({ where: { nope: 1 } })),
    ]);
  });

  test("where rejects unknown columns with relations", () => {
    typeCheckOnly(() => [
      // @ts-expect-error unknown column
      related.authors.findMany({ where: { dnoe: false } }),
      // @ts-expect-error unknown column
      related.authors.findMany({ where: { done: false, dnoe: false } }),
      // @ts-expect-error unknown column on a table left out of relations
      related.tags.findMany({ where: { dnoe: false } }),
      // @ts-expect-error unknown column
      related.authors.findMany({ where: { books: { some: { nope: "x" } } } }),
      // @ts-expect-error unknown column
      related.authors.findMany({ where: { books: { every: { nope: "x" } } } }),
      // @ts-expect-error unknown column
      related.authors.findMany({ where: { books: { none: { nope: "x" } } } }),
      related.authors.findMany({
        // @ts-expect-error unknown column
        include: { books: { where: { title: "x", nope: "x" } } },
      }),
    ]);
  });

  test("logical where rejects unknown columns", () => {
    typeCheckOnly(() => [
      // @ts-expect-error unknown column
      plain.authors.findMany({ where: { $and: [{ nope: "x" }] } }),
      // @ts-expect-error unknown column
      plain.authors.findMany({ where: { $and: { nope: "x" } } }),
      // @ts-expect-error unknown column
      plain.authors.findMany({ where: { $or: [{ nope: "x" }] } }),
      // @ts-expect-error unknown column
      plain.authors.findMany({ where: { $not: [{ nope: "x" }] } }),
      // @ts-expect-error unknown column
      plain.authors.updateMany({ where: { $and: [{ nope: "x" }] }, data: {} }),
      // @ts-expect-error unknown column
      plain.authors.deleteMany({ where: { $and: [{ nope: "x" }] } }),
      // @ts-expect-error unknown column
      related.authors.findMany({ where: { $and: [{ nope: "x" }] } }),
      // @ts-expect-error unknown column on a table left out of relations
      related.tags.findMany({ where: { $and: [{ nope: "x" }] } }),
      related.authors.findMany({
        // @ts-expect-error unknown column
        where: { books: { some: { $and: [{ nope: "x" }] } } },
      }),
    ]);
  });

  test("orderBy and data reject unknown columns", () => {
    typeCheckOnly(() => [
      // @ts-expect-error unknown column
      plain.authors.findMany({ orderBy: { name: "asc", nope: "asc" } }),
      // @ts-expect-error unknown column on a table with defaults
      plain.authors.create({ data: { id: "a", name: "x", nmae: "x" } }),
      // @ts-expect-error unknown column on a table without defaults
      plain.tags.create({ data: { email: "e", bread: "b", bred: "x" } }),
      // @ts-expect-error unknown column
      plain.authors.update({ where: { id: "a" }, data: { done: true, no: 1 } }),
    ]);
  });

  test("valid filters compile", () => {
    const readonlyFilter = { $and: [{ name: "a" }] } as const;

    typeCheckOnly(() => [
      plain.authors.findMany({ where: { name: { contains: "a" } } }),
      plain.authors.findMany({ where: { nickname: null, done: true } }),
      plain.authors.findMany({ where: { nickname: { equals: null } } }),
      plain.authors.findMany({ where: readonlyFilter }),
      related.authors.findMany({
        where: {
          $or: [{ name: "a" }, { books: { none: {} } }],
          $and: { name: "a" },
          $not: [{ done: true }],
          books: { some: { title: "a" }, every: { id: { in: ["a"] } } },
        },
      }),
      related.books.create({
        data: { id: "a", title: "b", author: { connect: { id: "c" } } },
      }),
    ]);
  });

  test("generic wrappers pass where and options through", () => {
    const byWhere = <TWhere extends AuthorWhere>(where: TWhere) =>
      plain.authors.findMany({ where: { $and: [where, { done: true }] } });

    const byTable = <T extends Table>(
      client: TableClient<T>,
      where: TableWhere<T>,
    ) => client.findMany({ where });

    const byOptions = <
      const TOptions extends { where?: AuthorWhere; select?: { id: true } },
    >(
      options: TOptions,
    ) => plain.authors.findMany(options);

    const selectId = () => byOptions({ select: { id: true } });

    expectTypeOf<Awaited<ReturnType<typeof selectId>>>().toEqualTypeOf<
      { id: string }[]
    >();
    expect(byWhere).toBeFunction();
    expect(byTable).toBeFunction();
  });
});
