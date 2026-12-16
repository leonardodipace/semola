import { describe, expect, test } from "bun:test";
import type { SqlClient } from "../client/types.js";
import { integrationAdapters } from "../integration-helpers.js";
import { many } from "../orm/index.js";
import { getDialect } from "./index.js";
import { postsTable, usersTable } from "./test-fixtures.js";

const schemaSql = {
  sqlite: {
    users:
      "CREATE TABLE users (id TEXT PRIMARY KEY, first_name TEXT NOT NULL, created_at TEXT NOT NULL, is_active INTEGER NOT NULL)",
    posts:
      "CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT NOT NULL, author_id TEXT NOT NULL)",
    insertUser:
      "INSERT INTO users (id, first_name, created_at, is_active) VALUES (?, ?, ?, ?)",
    insertPost: "INSERT INTO posts (id, title, author_id) VALUES (?, ?, ?)",
  },
  postgres: {
    users:
      "CREATE TABLE users (id TEXT PRIMARY KEY, first_name TEXT NOT NULL, created_at TIMESTAMP NOT NULL, is_active BOOLEAN NOT NULL)",
    posts:
      "CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT NOT NULL, author_id TEXT NOT NULL)",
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

    test("updateMany and deleteMany with empty $or affect no rows, and deleteMany filters", async () => {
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

      const deletedAda = await dialect.deleteMany(sql, {
        where: { firstName: "Ada" },
      });
      const remaining = await dialect.findMany(sql, {});

      expect(deletedAda.map((row) => row.id)).toEqual(["user-1"]);
      expect(remaining.map((row) => row.id)).toEqual(["user-2"]);

      await sql.close();
    });
  });
}
