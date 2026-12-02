import { describe, expect, test } from "bun:test";
import type { SqlClient } from "../client/types.js";
import { json, jsonb, uuid } from "../column/index.js";
import { integrationAdapters } from "../integration-helpers.js";
import { many, one } from "../orm/index.js";
import { defineTable } from "../table/index.js";
import { getDialect } from "./index.js";
import { postsTable, usersTable } from "./test-fixtures.js";

const metaTable = defineTable({
  sqlName: "meta",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    payload: json("payload").notNull(),
    settings: jsonb("settings").notNull(),
  },
});

const schemaSql = {
  sqlite: {
    users:
      "CREATE TABLE users (id TEXT PRIMARY KEY, first_name TEXT NOT NULL, created_at TEXT NOT NULL, is_active INTEGER NOT NULL)",
    posts:
      "CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT NOT NULL, author_id TEXT NOT NULL)",
    meta: "CREATE TABLE meta (id TEXT PRIMARY KEY, payload TEXT NOT NULL, settings TEXT NOT NULL)",
    insertUser:
      "INSERT INTO users (id, first_name, created_at, is_active) VALUES (?, ?, ?, ?)",
    insertPost: "INSERT INTO posts (id, title, author_id) VALUES (?, ?, ?)",
  },
  postgres: {
    users:
      "CREATE TABLE users (id TEXT PRIMARY KEY, first_name TEXT NOT NULL, created_at TIMESTAMP NOT NULL, is_active BOOLEAN NOT NULL)",
    posts:
      "CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT NOT NULL, author_id TEXT NOT NULL)",
    meta: "CREATE TABLE meta (id TEXT PRIMARY KEY, payload JSONB NOT NULL, settings JSONB NOT NULL)",
    insertUser:
      "INSERT INTO users (id, first_name, created_at, is_active) VALUES ($1, $2, $3, $4)",
    insertPost: "INSERT INTO posts (id, title, author_id) VALUES ($1, $2, $3)",
  },
} as const;

for (const live of integrationAdapters()) {
  describe(`${live.name} dialect integration`, () => {
    const ddl = schemaSql[live.adapter];

    const setupUsers = async (sql: SqlClient) => {
      await live.beforeEach?.();
      await sql.unsafe(ddl.users);
    };

    const setupUsersAndPosts = async (sql: SqlClient) => {
      await setupUsers(sql);
      await sql.unsafe(ddl.posts);
    };

    const setupMeta = async (sql: SqlClient) => {
      await live.beforeEach?.();
      await sql.unsafe(ddl.meta);
    };

    const insertUser = async (
      sql: SqlClient,
      id: string,
      firstName: string,
      createdAt: string,
      isActive = true,
    ) => {
      await sql.unsafe(ddl.insertUser, [id, firstName, createdAt, isActive]);
    };

    const insertPost = async (
      sql: SqlClient,
      id: string,
      title: string,
      authorId: string,
    ) => {
      await sql.unsafe(ddl.insertPost, [id, title, authorId]);
    };

    test("findMany executes with where, booleans, and hasMany include options", async () => {
      const sql = live.createSql();

      await setupUsersAndPosts(sql);
      await insertUser(
        sql,
        "user-1",
        "John",
        "2025-01-01T00:00:00.000Z",
        false,
      );
      await insertPost(sql, "post-1", "Zebra", "user-1");
      await insertPost(sql, "post-2", "Alpha", "user-1");
      await insertPost(sql, "post-3", "Beta", "user-1");

      const dialect = getDialect({
        adapter: live.adapter,
        table: usersTable,
        relations: { posts: many(() => postsTable) },
      });
      const rows = await dialect.findMany(sql, {
        where: { id: "user-1" },
        include: {
          posts: {
            select: { title: true },
            orderBy: { title: "asc" },
            take: 2,
          },
        },
      });

      expect(rows).toHaveLength(1);
      expect(rows[0]?.isActive).toBe(false);
      expect(rows[0]?.posts).toEqual([{ title: "Alpha" }, { title: "Beta" }]);

      await sql.close();
    });

    test("findMany cursor and negative take page in orderBy order", async () => {
      const sql = live.createSql();

      await setupUsers(sql);
      await insertUser(sql, "user-0", "Zoe", "2025-01-01T00:00:00.000Z");
      await insertUser(sql, "user-1", "Ada", "2025-01-02T00:00:00.000Z");
      await insertUser(sql, "user-2", "Grace", "2025-01-03T00:00:00.000Z");
      await insertUser(sql, "user-3", "Alan", "2025-01-04T00:00:00.000Z");

      const dialect = getDialect({
        adapter: live.adapter,
        table: usersTable,
        relations: {},
      });
      const next = await dialect.findMany(sql, {
        cursor: { id: "user-2" },
        orderBy: { id: "asc" },
        take: 2,
        skip: 1,
      });
      const previous = await dialect.findMany(sql, {
        cursor: { id: "user-2" },
        orderBy: { id: "asc" },
        take: -2,
        skip: 1,
      });

      expect(next.map((row) => row.id)).toEqual(["user-3"]);
      expect(previous.map((row) => row.id)).toEqual(["user-0", "user-1"]);

      await sql.close();
    });

    test("findUnique, findFirst, update, and delete return expected rows", async () => {
      const sql = live.createSql();

      await setupUsers(sql);
      await insertUser(sql, "user-1", "John", "2025-01-01T00:00:00.000Z");
      await insertUser(sql, "user-2", "Alice", "2025-01-02T00:00:00.000Z");

      const dialect = getDialect({
        adapter: live.adapter,
        table: usersTable,
        relations: {},
      });

      const unique = await dialect.findUnique(sql, {
        where: { id: "user-1" },
      });
      const first = await dialect.findFirst(sql, {
        orderBy: { createdAt: "desc" },
      });
      const updated = await dialect.update(sql, {
        where: { id: "user-1" },
        data: { firstName: "Grace" },
      });
      const deleted = await dialect.delete(sql, {
        where: { id: "user-2" },
      });
      const missing = await dialect.findUnique(sql, {
        where: { id: "user-2" },
      });

      expect(unique?.firstName).toBe("John");
      expect(first?.id).toBe("user-2");
      expect(updated.firstName).toBe("Grace");
      expect(deleted.id).toBe("user-2");
      expect(missing).toBeNull();

      await sql.close();
    });

    test("create, createMany, updateMany, and deleteMany execute", async () => {
      const sql = live.createSql();

      await setupUsers(sql);

      const dialect = getDialect({
        adapter: live.adapter,
        table: usersTable,
        relations: {},
      });
      const created = await dialect.create(sql, {
        data: {
          id: "user-1",
          firstName: "Ada",
          createdAt: new Date("2025-01-01T00:00:00.000Z"),
        },
      });
      const createdMany = await dialect.createMany(sql, {
        data: [
          {
            id: "user-2",
            firstName: "Grace",
            createdAt: new Date("2025-01-02T00:00:00.000Z"),
            isActive: false,
          },
          {
            id: "user-3",
            firstName: "Linus",
            createdAt: new Date("2025-01-03T00:00:00.000Z"),
            isActive: true,
          },
        ],
      });
      const updatedMany = await dialect.updateMany(sql, {
        where: { isActive: false },
        data: { firstName: "Inactive" },
      });
      const deletedMany = await dialect.deleteMany(sql, {
        where: { firstName: "Inactive" },
      });

      expect(created).toMatchObject({ id: "user-1", firstName: "Ada" });
      expect(created.isActive).toBe(true);
      expect(createdMany).toHaveLength(2);
      expect(updatedMany).toHaveLength(1);
      expect(updatedMany[0]?.firstName).toBe("Inactive");
      expect(deletedMany).toHaveLength(1);
      expect(deletedMany[0]?.id).toBe("user-2");

      await sql.close();
    });

    test("create and update parse JSON values", async () => {
      const sql = live.createSql();

      await setupMeta(sql);

      const dialect = getDialect({
        adapter: live.adapter,
        table: metaTable,
        relations: {},
      });
      const created = await dialect.create(sql, {
        data: {
          id: "meta-1",
          payload: { tags: ["a", "b"] },
          settings: [1, 2],
        },
      });
      const updated = await dialect.update(sql, {
        where: { id: "meta-1" },
        data: {
          payload: { tags: ["c"] },
        },
      });

      expect(created.payload).toEqual({ tags: ["a", "b"] });
      expect(created.settings).toEqual([1, 2]);
      expect(updated.payload).toEqual({ tags: ["c"] });

      await sql.close();
    });

    test("findMany filters rows with logical where clauses", async () => {
      const sql = live.createSql();

      await setupUsers(sql);
      await insertUser(sql, "user-1", "John", "2025-01-01T00:00:00.000Z", true);
      await insertUser(
        sql,
        "user-2",
        "Jane",
        "2025-01-02T00:00:00.000Z",
        false,
      );
      await insertUser(sql, "user-3", "Joao", "2025-01-03T00:00:00.000Z", true);

      const dialect = getDialect({
        adapter: live.adapter,
        table: usersTable,
        relations: {},
      });
      const rows = await dialect.findMany(sql, {
        where: {
          $or: [{ firstName: { startsWith: "Jo" } }, { isActive: false }],
          $not: { firstName: "Jane" },
        },
        orderBy: { id: "asc" },
      });

      expect(rows.map((row) => row.id)).toEqual(["user-1", "user-3"]);

      await sql.close();
    });

    test("updateMany and deleteMany with empty $or affect no rows", async () => {
      const sql = live.createSql();

      await setupUsers(sql);
      await insertUser(sql, "user-1", "Ada", "2025-01-01T00:00:00.000Z");
      await insertUser(sql, "user-2", "Grace", "2025-01-02T00:00:00.000Z");

      const dialect = getDialect({
        adapter: live.adapter,
        table: usersTable,
        relations: {},
      });
      const updatedMany = await dialect.updateMany(sql, {
        where: { $or: [] },
        data: { firstName: "Changed" },
      });
      const deletedMany = await dialect.deleteMany(sql, {
        where: { $or: [] },
      });
      const rows = await dialect.findMany(sql, {
        orderBy: { firstName: "asc" },
      });

      expect(updatedMany).toHaveLength(0);
      expect(deletedMany).toHaveLength(0);
      expect(rows).toHaveLength(2);
      expect(rows[0]?.firstName).toBe("Ada");
      expect(rows[1]?.firstName).toBe("Grace");

      await sql.close();
    });

    test("findMany applies logical where clauses in nested includes", async () => {
      const sql = live.createSql();

      await setupUsersAndPosts(sql);
      await insertUser(sql, "user-1", "Ada", "2025-01-01T00:00:00.000Z");
      await insertPost(sql, "post-1", "Hello", "user-1");
      await insertPost(sql, "post-2", "World", "user-1");
      await insertPost(sql, "post-3", "release notes", "user-1");

      const dialect = getDialect({
        adapter: live.adapter,
        table: usersTable,
        relations: { posts: many(() => postsTable) },
      });
      const rows = await dialect.findMany(sql, {
        where: { id: "user-1" },
        include: {
          posts: {
            where: {
              $or: [
                { title: { contains: "release" } },
                { title: { startsWith: "Hello" } },
              ],
            },
            orderBy: { title: "asc" },
          },
        },
      });

      expect(rows).toHaveLength(1);
      expect(rows[0]?.posts?.map((post) => post.title)).toEqual([
        "Hello",
        "release notes",
      ]);

      await sql.close();
    });

    test("hasOne includes execute and return null when missing", async () => {
      const sql = live.createSql();

      await setupUsersAndPosts(sql);
      await insertUser(sql, "user-1", "Ada", "2025-01-01T00:00:00.000Z");
      await insertPost(sql, "post-1", "Hello", "user-1");
      await insertPost(sql, "post-2", "Missing", "missing-user");

      const dialect = getDialect({
        adapter: live.adapter,
        table: postsTable,
        relations: { author: one("authorId", () => usersTable) },
      });
      const rows = await dialect.findMany(sql, {
        orderBy: { title: "asc" },
        include: { author: true },
      });

      expect(rows[0]?.author?.firstName).toBe("Ada");
      expect(rows[1]?.author).toBeNull();

      await sql.close();
    });
  });
}
