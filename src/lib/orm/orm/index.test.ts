import { describe, expect, test } from "bun:test";
import { string, uuid } from "../column/index.js";
import { defineTable } from "../table/index.js";
import { createOrm, many, one } from "./index.js";

const usersTable = defineTable({
  sqlName: "users",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    name: string("name").notNull(),
    email: string("email").notNull().unique(),
  },
});

describe("nested include options", () => {
  const definePostWithAuthorTable = (sqlName: string) =>
    defineTable({
      sqlName,
      columns: {
        id: uuid("id").primaryKey().notNull(),
        title: string("title").notNull(),
        userId: uuid("user_id")
          .notNull()
          .references(() => usersTable.columns.id),
      },
    });

  const definePostWithAuthorAndContentTable = (sqlName: string) =>
    defineTable({
      sqlName,
      columns: {
        id: uuid("id").primaryKey().notNull(),
        title: string("title").notNull(),
        content: string("content").notNull(),
        userId: uuid("user_id")
          .notNull()
          .references(() => usersTable.columns.id),
      },
    });

  const createOrmWithAuthorRelation = <
    TPostsTable extends ReturnType<typeof definePostWithAuthorTable>,
  >(
    postsTable: TPostsTable,
  ) =>
    createOrm({
      client: new Bun.SQL(":memory:"),
      tables: { users: usersTable, posts: postsTable },
      relations: {
        users: { posts: many(() => postsTable) },
        posts: { author: one("userId", () => usersTable) },
      },
    });

  test("select on depth-3 nested include narrows type correctly", async () => {
    const postsWithAuthorTable = definePostWithAuthorAndContentTable(
      "posts_select_depth3",
    );
    const orm = createOrmWithAuthorRelation(postsWithAuthorTable);

    // "author.posts" with select — type must only contain selected columns.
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

  test("nested include with select does not produce never in sibling relation type", async () => {
    const postsWithAuthorTable = definePostWithAuthorTable("posts_never_check");
    const orm = createOrmWithAuthorRelation(postsWithAuthorTable);

    // "author" appears in type (depth 2) — must be a proper type, not never
    const _check: Parameters<typeof orm.users.findMany>[0] = {
      include: {
        posts: {
          include: {
            author: {
              // author.posts is depth 3 — no type info but MUST NOT produce `posts: never`
              include: { posts: { select: { title: true } } },
            },
          },
        },
      },
    };

    expect(_check).toBeDefined();
    await orm.$raw.close();
  });
});
