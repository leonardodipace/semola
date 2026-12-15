import { describe, expect, test } from "bun:test";
import { mightThrow } from "../../errors/index.js";
import type { SqlClient } from "../client/types.js";
import { boolean, date, json, string, uuid } from "../column/index.js";
import {
  integrationAdapters,
  PG_ID,
  PG_ID_2,
  PG_ID_3,
} from "../integration-helpers.js";
import { defineTable } from "../table/index.js";
import { createOrm, many, one } from "./index.js";

const usersTable = defineTable({
  sqlName: "users",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    name: string("name").notNull(),
    email: string("email").notNull().unique(),
    isActive: boolean("is_active")
      .notNull()
      .default(() => true),
    createdAt: date("created_at").notNull(),
  },
});

const postsTable = defineTable({
  sqlName: "posts",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    title: string("title").notNull(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => usersTable.columns.id),
  },
});

const metaTable = defineTable({
  sqlName: "meta",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    payload: json("payload").notNull(),
  },
});

const notesTable = defineTable({
  sqlName: "notes",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    userId: uuid("user_id").references(() => usersTable.columns.id),
  },
});

const schemaSql = {
  sqlite: {
    users:
      "CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, is_active INTEGER NOT NULL, created_at TEXT NOT NULL)",
    posts:
      "CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT NOT NULL, author_id TEXT NOT NULL)",
    meta: "CREATE TABLE meta (id TEXT PRIMARY KEY, payload TEXT NOT NULL)",
    notes: "CREATE TABLE notes (id TEXT PRIMARY KEY, user_id TEXT)",
  },
  postgres: {
    users:
      "CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, is_active BOOLEAN NOT NULL, created_at TIMESTAMP NOT NULL)",
    posts:
      "CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT NOT NULL, author_id TEXT NOT NULL)",
    meta: "CREATE TABLE meta (id TEXT PRIMARY KEY, payload JSONB NOT NULL)",
    notes: "CREATE TABLE notes (id TEXT PRIMARY KEY, user_id TEXT)",
  },
} as const;

for (const live of integrationAdapters()) {
  describe(`${live.name} orm integration`, () => {
    const ddl = schemaSql[live.adapter];
    const id = live.adapter === "postgres" ? PG_ID : "u1";
    const id2 = live.adapter === "postgres" ? PG_ID_2 : "u2";
    const postId = live.adapter === "postgres" ? PG_ID_3 : "p1";

    const open = async () => {
      await live.beforeEach?.();

      const orm = createOrm({
        client: live.createSql(),
        tables: {
          users: usersTable,
          posts: postsTable,
          meta: metaTable,
          notes: notesTable,
        },
        relations: {
          users: {
            posts: many(() => postsTable),
            notes: many(() => notesTable),
          },
          posts: { author: one("authorId", () => usersTable) },
          notes: { user: one("userId", () => usersTable) },
        },
      });

      await orm.$raw.unsafe(ddl.users);
      await orm.$raw.unsafe(ddl.posts);
      await orm.$raw.unsafe(ddl.meta);
      await orm.$raw.unsafe(ddl.notes);

      return orm;
    };

    const createAda = (
      orm: Pick<Awaited<ReturnType<typeof open>>, "users">,
    ) => {
      return orm.users.create({
        data: {
          id,
          name: "Ada",
          email: "ada@example.com",
          createdAt: new Date("2025-01-01T00:00:00.000Z"),
        },
      });
    };

    test("connect and disconnect one() relations", async () => {
      const orm = await open();
      await createAda(orm);

      const post = await orm.posts.create({
        data: { id: postId, title: "First", author: { connect: { id } } },
        include: { author: true },
      });
      await orm.notes.create({
        data: { id: postId, user: { connect: { email: "ada@example.com" } } },
      });
      const note = await orm.notes.update({
        where: { id: postId },
        data: { user: { disconnect: true } },
      });

      expect(post.authorId).toBe(id);
      expect(post.author?.name).toBe("Ada");
      expect(note.userId).toBeNull();

      await orm.$raw.close();
    });

    test("connect and disconnect many() relations", async () => {
      const orm = await open();
      await createAda(orm);
      await orm.notes.createMany({ data: [{ id: postId }, { id: id2 }] });

      const connected = await orm.users.update({
        where: { id },
        data: { notes: { connect: [{ id: postId }, { id: id2 }] } },
        include: { notes: true },
      });
      const disconnected = await orm.users.update({
        where: { id },
        data: { name: "Augusta", notes: { disconnect: [{ id: postId }] } },
        include: { notes: true },
      });

      expect(connected.notes).toHaveLength(2);
      expect(disconnected.name).toBe("Augusta");
      expect(disconnected.notes.map((note) => note.id)).toEqual([id2]);

      await orm.$raw.close();
    });

    test("missing connect target throws and rolls back the write", async () => {
      const orm = await open();

      const [error] = await mightThrow(
        orm.users.create({
          data: {
            id,
            name: "Ada",
            email: "ada@example.com",
            createdAt: new Date("2025-01-01T00:00:00.000Z"),
            notes: { connect: [{ id: postId }] },
          },
        }),
      );

      expect(error?.message).toContain("notes");
      expect(await orm.users.findMany()).toHaveLength(0);

      await orm.$raw.close();
    });

    test.skipIf(live.adapter !== "sqlite")(
      "serializes concurrent relation writes that open a transaction",
      async () => {
        const orm = await open();
        await createAda(orm);

        const postId2 = "p2";
        const results = await Promise.allSettled([
          orm.posts.create({
            data: {
              id: postId,
              title: "First",
              author: { connect: { id } },
            },
          }),
          orm.posts.create({
            data: {
              id: postId2,
              title: "Second",
              author: { connect: { id } },
            },
          }),
        ]);

        expect(results.every((result) => result.status === "fulfilled")).toBe(
          true,
        );
        expect(await orm.posts.findMany()).toHaveLength(2);

        await orm.$raw.close();
      },
    );

    test("crud round-trip with defaults and filters", async () => {
      const orm = await open();

      const created = await orm.users.create({
        data: {
          id,
          name: "Ada",
          email: "ada@example.com",
          createdAt: new Date("2025-01-01T00:00:00.000Z"),
        },
      });
      await orm.users.create({
        data: {
          id: id2,
          name: "Grace",
          email: "grace@example.com",
          isActive: false,
          createdAt: new Date("2025-01-02T00:00:00.000Z"),
        },
      });

      expect(created.isActive).toBe(true);

      const found = await orm.users.findUnique({ where: { id } });
      const inactive = await orm.users.findMany({
        where: { isActive: false },
      });
      const updated = await orm.users.update({
        where: { id },
        data: { name: "Augusta" },
      });
      const deleted = await orm.users.delete({ where: { id: id2 } });

      expect(found?.email).toBe("ada@example.com");
      expect(inactive).toHaveLength(1);
      expect(updated.name).toBe("Augusta");
      expect(deleted.id).toBe(id2);
      expect(await orm.users.findUnique({ where: { id: id2 } })).toBeNull();

      await orm.$raw.close();
    });

    test("json string dbDefault is stored as valid JSON", async () => {
      await live.beforeEach?.();

      const items = defineTable({
        sqlName: "items",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          label: json("label").notNull().dbDefault("anon"),
        },
      });
      const defaultSql = items.columns.label?._meta.dbDefault;

      if (!defaultSql) {
        throw new Error("missing dbDefault");
      }

      expect(JSON.parse(defaultSql.slice(1, -1).replaceAll("''", "'"))).toBe(
        "anon",
      );

      const sqlType = live.adapter === "postgres" ? "JSON" : "TEXT";
      const orm = createOrm({
        client: live.createSql(),
        tables: { items },
      });

      await orm.$raw.unsafe(
        `CREATE TABLE items (id TEXT PRIMARY KEY NOT NULL, label ${sqlType} NOT NULL DEFAULT ${defaultSql})`,
      );

      const created = await orm.items.create({ data: { id } });

      expect(created.label).toBe("anon");

      const selectSql =
        live.adapter === "postgres"
          ? "SELECT label::text AS label FROM items WHERE id = $1"
          : "SELECT label FROM items WHERE id = ?";
      const [stored] = await orm.$raw.unsafe(selectSql, [id]);

      expect(JSON.parse(String(stored?.label))).toBe("anon");

      await orm.$raw.close();
    });

    test("createMany and updateMany return booleans, not integers, and deleteMany filters", async () => {
      const orm = await open();

      const created = await orm.users.createMany({
        data: [
          {
            id,
            name: "Ada",
            email: "ada@example.com",
            isActive: false,
            createdAt: new Date("2025-01-01T00:00:00.000Z"),
          },
          {
            id: id2,
            name: "Grace",
            email: "grace@example.com",
            createdAt: new Date("2025-01-02T00:00:00.000Z"),
          },
        ],
      });
      const updated = await orm.users.updateMany({
        where: { isActive: true },
        data: { isActive: false },
      });
      const stillActive = await orm.users.findMany({
        where: { isActive: true },
      });

      expect(created.map((user) => user.isActive).sort()).toEqual([
        false,
        true,
      ]);
      expect(updated.map((user) => user.isActive)).toEqual([false]);
      expect(stillActive).toEqual([]);

      const deleted = await orm.users.deleteMany({ where: { name: "Ada" } });
      const remaining = await orm.users.findMany({});

      expect(deleted.map((user) => user.name)).toEqual(["Ada"]);
      expect(remaining.map((user) => user.name)).toEqual(["Grace"]);

      await orm.$raw.close();
    });

    test("json columns round-trip arrays, strings, numbers, and nested values", async () => {
      const orm = await open();
      const values = [
        ["a", "b"],
        'he said "hi" and it\'s fine',
        42,
        { nested: { list: [1, null, true], text: "café" } },
        "42",
        "true",
      ];
      const pgIds = [
        id,
        id2,
        postId,
        "44444444-4444-4444-4444-444444444444",
        "55555555-5555-5555-5555-555555555555",
        "66666666-6666-6666-6666-666666666666",
      ];

      for (const [index, payload] of values.entries()) {
        const rowId = live.adapter === "postgres" ? pgIds[index] : `m${index}`;

        if (!rowId) throw new Error("missing id");

        await orm.meta.create({ data: { id: rowId, payload } });

        const found = await orm.meta.findUnique({ where: { id: rowId } });

        expect(found?.payload).toEqual(payload);
      }

      if (live.adapter === "postgres") {
        const [stored] = await orm.$raw.unsafe(
          "SELECT jsonb_typeof(payload) AS type FROM meta WHERE id = $1",
          [id],
        );

        expect(stored?.type).toBe("array");
      }

      await orm.$raw.close();
    });

    test("failed relation write inside $transaction only undoes its own savepoint", async () => {
      const orm = await open();

      await orm.$transaction(async (tx) => {
        await createAda(tx);

        const [error] = await mightThrow(
          tx.users.create({
            data: {
              id: id2,
              name: "Grace",
              email: "grace@example.com",
              createdAt: new Date("2025-01-02T00:00:00.000Z"),
              notes: { connect: [{ id: postId }] },
            },
          }),
        );

        expect(error?.message).toContain("notes");

        await tx.notes.create({
          data: { id: postId, user: { connect: { id } } },
        });
      });

      expect((await orm.users.findMany()).map((user) => user.id)).toEqual([id]);

      const note = await orm.notes.findUnique({ where: { id: postId } });

      expect(note?.userId).toBe(id);

      await orm.$raw.close();
    });
  });
}

describe("sqlite orm integration", () => {
  const usersTable = defineTable({
    sqlName: "users",
    columns: {
      id: uuid("id").primaryKey().notNull(),
      name: string("name").notNull(),
      email: string("email").notNull().unique(),
    },
  });

  const createUsersSchema = async (sql: SqlClient) => {
    await sql.unsafe(
      "CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL)",
    );
  };

  test("$ping() resolves against sqlite", async () => {
    const orm = createOrm({
      client: new Bun.SQL(":memory:"),
      tables: { users: usersTable },
    });

    await orm.$ping();

    await orm.$raw.close();
  });

  test("enforces sqlite foreign keys on the first query inside a transaction", async () => {
    const authors = defineTable({
      sqlName: "authors",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id")
          .notNull()
          .references(() => authors.columns.id),
      },
    });
    const orm = createOrm({
      client: new Bun.SQL(":memory:"),
      tables: { authors, posts },
    });

    await orm.$raw.unsafe(`
      CREATE TABLE authors (id TEXT PRIMARY KEY NOT NULL);
      CREATE TABLE posts (
        id TEXT PRIMARY KEY NOT NULL,
        author_id TEXT NOT NULL REFERENCES authors(id)
      );
    `);

    const [error] = await mightThrow(
      orm.$transaction(async (tx) => {
        await tx.posts.create({
          data: { id: "p1", authorId: "missing" },
        });
      }),
    );

    expect(error?.message).toContain("FOREIGN KEY");

    await orm.$raw.close();
  });

  test("relation where every matches users whose posts all match, including users with none", async () => {
    const postsTable = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        published: boolean("published").notNull(),
        authorId: uuid("author_id")
          .notNull()
          .references(() => usersTable.columns.id),
      },
    });
    const orm = createOrm({
      client: new Bun.SQL(":memory:"),
      tables: { users: usersTable, posts: postsTable },
      relations: {
        users: { posts: many(() => postsTable) },
      },
    });

    await createUsersSchema(orm.$raw);
    await orm.$raw.unsafe(
      "CREATE TABLE posts (id TEXT PRIMARY KEY, published INTEGER NOT NULL, author_id TEXT NOT NULL)",
    );
    await orm.$raw.unsafe(
      "INSERT INTO users VALUES ('u1', 'Alice', 'a@x.com'), ('u2', 'Bob', 'b@x.com'), ('u3', 'Carol', 'c@x.com')",
    );
    await orm.$raw.unsafe(
      "INSERT INTO posts VALUES ('p1', 0, 'u1'), ('p2', 1, 'u1'), ('p3', 1, 'u2')",
    );

    const users = await orm.users.findMany({
      where: {
        posts: { every: { published: true } },
      },
      select: { id: true },
    });

    expect(users.map((user) => user.id).sort()).toEqual(["u2", "u3"]);

    await orm.$raw.close();
  });

  describe("nested include options", () => {
    test("depth-3 nested include honors the select on the innermost relation", async () => {
      const postsTable = defineTable({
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
      const orm = createOrm({
        client: new Bun.SQL(":memory:"),
        tables: { users: usersTable, posts: postsTable },
        relations: {
          users: { posts: many(() => postsTable) },
          posts: { author: one("userId", () => usersTable) },
        },
      });

      await createUsersSchema(orm.$raw);
      await orm.$raw.unsafe(
        "CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, user_id TEXT NOT NULL)",
      );
      await orm.$raw.unsafe(
        "INSERT INTO users VALUES ('u1', 'John', 'john@example.com')",
      );
      await orm.$raw.unsafe(
        "INSERT INTO posts VALUES ('p1', 'Hello', 'World', 'u1')",
      );

      const rows = await orm.users.findMany({
        include: {
          posts: {
            include: {
              author: {
                include: {
                  posts: { select: { title: true } },
                },
              },
            },
          },
        },
      });

      const firstUser = rows[0];
      const firstPost = firstUser?.posts[0];
      const author = firstPost?.author;
      const authorPosts = author?.posts;

      expect(authorPosts?.[0]?.title).toBe("Hello");
      expect(Object.keys(authorPosts?.[0] ?? {})).toEqual(["title"]);

      await orm.$raw.close();
    });

    test("deep bidirectional include matches runtime and inferred type", async () => {
      const exampleUsersTable = defineTable({
        sqlName: "users",
        columns: {
          id: uuid("id").primaryKey().notNull().default(Bun.randomUUIDv7),
          firstName: string("first_name").notNull(),
          lastName: string("last_name").notNull(),
        },
      });

      const examplePostsTable = defineTable({
        sqlName: "posts",
        columns: {
          id: uuid("id").primaryKey().notNull().default(Bun.randomUUIDv7),
          title: string("title").notNull(),
          content: string("content").notNull(),
          authorId: uuid("author_id")
            .notNull()
            .references(() => exampleUsersTable.columns.id),
        },
      });

      const orm = createOrm({
        client: new Bun.SQL(":memory:"),
        tables: {
          users: exampleUsersTable,
          posts: examplePostsTable,
        },
        relations: {
          users: {
            posts: many(() => examplePostsTable),
          },
          posts: {
            author: one("authorId", () => exampleUsersTable),
          },
        },
      });

      await orm.$raw.unsafe(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY NOT NULL,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL
      );

      CREATE TABLE posts (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        author_id TEXT NOT NULL REFERENCES users(id)
      );
    `);

      const leo = await orm.users.create({
        data: {
          firstName: "Leonardo",
          lastName: "Dipace",
        },
      });

      await orm.posts.create({
        data: {
          title: "Hello World",
          content: "Hello World",
          authorId: leo.id,
        },
      });

      const result = await orm.users.findMany({
        include: {
          posts: {
            include: {
              author: {
                include: {
                  posts: {
                    include: {
                      author: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

      const firstUser = result[0];
      const firstPost = firstUser?.posts[0];
      const author = firstPost?.author;
      const nestedPost = author?.posts[0];
      const nestedAuthor = nestedPost?.author;
      const nestedName: string | undefined = nestedAuthor?.firstName;

      expect(nestedName).toBe("Leonardo");
      expect(author?.posts).toHaveLength(1);
      expect(author?.lastName).toBe("Dipace");

      const selected = await orm.users.findMany({
        include: {
          posts: {
            select: {
              title: true,
            },
            include: {
              author: true,
            },
          },
        },
      });

      const selectedUser = selected[0];
      const selectedPost = selectedUser?.posts[0];
      const selectedTitle: string | undefined = selectedPost?.title;
      // @ts-expect-error content is not selected on posts
      const selectedContent = selectedPost?.content;

      expect(selectedTitle).toBe("Hello World");
      expect(selectedContent).toBeUndefined();

      await orm.$raw.close();
    });

    test("resolves many() through a join table that references two parents", async () => {
      const studentTable = defineTable({
        sqlName: "students",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          firstName: string("first_name").notNull(),
        },
      });

      const examsTable = defineTable({
        sqlName: "exams",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          name: string("name").notNull(),
        },
      });

      const studentsToExamsTable = defineTable({
        sqlName: "students_to_exams",
        columns: {
          studentId: uuid("student_id")
            .primaryKey()
            .notNull()
            .references(() => studentTable.columns.id),
          examId: uuid("exam_id")
            .primaryKey()
            .notNull()
            .references(() => examsTable.columns.id),
        },
      });

      const orm = createOrm({
        client: new Bun.SQL(":memory:"),
        tables: {
          students: studentTable,
          exams: examsTable,
          studentsToExams: studentsToExamsTable,
        },
        relations: {
          exams: {
            studentsToExams: many(() => studentsToExamsTable),
          },
        },
      });

      await orm.$raw.unsafe(`
        CREATE TABLE students (id TEXT PRIMARY KEY NOT NULL, first_name TEXT NOT NULL);
        CREATE TABLE exams (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL);
        CREATE TABLE students_to_exams (
          student_id TEXT NOT NULL REFERENCES students(id),
          exam_id TEXT NOT NULL REFERENCES exams(id),
          PRIMARY KEY (student_id, exam_id)
        );
      `);

      await orm.students.createMany({
        data: [
          { id: "S1", firstName: "Mario" },
          { id: "S2", firstName: "Silvia" },
        ],
      });
      await orm.exams.createMany({
        data: [
          { id: "E1", name: "Math" },
          { id: "E2", name: "Physics" },
        ],
      });
      await orm.studentsToExams.createMany({
        data: [
          { examId: "E1", studentId: "S1" },
          { examId: "E1", studentId: "S2" },
          { examId: "E2", studentId: "S1" },
        ],
      });

      const [error] = await mightThrow(
        orm.studentsToExams.create({
          data: { examId: "E1", studentId: "missing" },
        }),
      );

      expect(error?.message).toContain("FOREIGN KEY");

      const exams = await orm.exams.findMany({
        include: { studentsToExams: true },
      });
      const studentIds = exams
        .map((exam) => [
          exam.id,
          exam.studentsToExams.map((row) => row.studentId).sort(),
        ])
        .sort();

      expect(studentIds).toEqual([
        ["E1", ["S1", "S2"]],
        ["E2", ["S1"]],
      ]);

      await orm.$raw.close();
    });

    test("relation name matching a table name does not cause a conflict", async () => {
      const studentTable = defineTable({
        sqlName: "students",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          firstName: string("first_name").notNull(),
        },
      });

      const examsTable = defineTable({
        sqlName: "exams",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          name: string("name").notNull(),
        },
      });

      const studentsToExamsTable = defineTable({
        sqlName: "students_to_exams",
        columns: {
          studentId: uuid("student_id")
            .primaryKey()
            .notNull()
            .references(() => studentTable.columns.id),
          examId: uuid("exam_id")
            .primaryKey()
            .notNull()
            .references(() => examsTable.columns.id),
        },
      });

      const orm = createOrm({
        client: new Bun.SQL(":memory:"),
        tables: {
          students: studentTable,
          exams: examsTable,
          studentsToExams: studentsToExamsTable,
        },
        relations: {
          studentsToExams: {
            exams: one("examId", () => examsTable),
          },
        },
      });

      await orm.$raw.unsafe(`
      CREATE TABLE students (id TEXT PRIMARY KEY NOT NULL, first_name TEXT NOT NULL);
      CREATE TABLE exams (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL);
      CREATE TABLE students_to_exams (
        student_id TEXT NOT NULL REFERENCES students(id),
        exam_id TEXT NOT NULL REFERENCES exams(id),
        PRIMARY KEY (student_id, exam_id)
      );
    `);

      await orm.students.createMany({
        data: [{ id: "S1", firstName: "John" }],
      });
      await orm.exams.createMany({ data: [{ id: "E1", name: "Math" }] });
      await orm.studentsToExams.createMany({
        data: [{ studentId: "S1", examId: "E1" }],
      });

      const rows = await orm.studentsToExams.findMany({
        include: { exams: true },
      });

      expect(rows).toHaveLength(1);
      expect(rows[0]?.exams).toMatchObject({ id: "E1", name: "Math" });

      await orm.$raw.close();
    });
  });

  describe("hooks", () => {
    test("afterCreate receives result", async () => {
      let afterResult: unknown;

      const orm = createOrm({
        client: new Bun.SQL(":memory:"),
        tables: { users: usersTable },
        hooks: {
          afterCreate(ctx) {
            afterResult = ctx.result;
          },
        },
      });

      await createUsersSchema(orm.$raw);

      const created = await orm.users.create({
        data: { id: "u1", name: "Alice", email: "alice@example.com" },
      });

      expect(afterResult).toEqual(created);

      await orm.$raw.close();
    });

    test("beforeFindMany and afterFindMany receive table context", async () => {
      let beforeTableName: string | undefined;
      let afterTableName: string | undefined;
      let afterRowCount: number | undefined;

      const orm = createOrm({
        client: new Bun.SQL(":memory:"),
        tables: { users: usersTable },
        hooks: {
          beforeFindMany(ctx) {
            beforeTableName = ctx.tableName;
          },
          afterFindMany(ctx) {
            afterTableName = ctx.tableName;
            afterRowCount = ctx.result?.length;
          },
        },
      });

      await createUsersSchema(orm.$raw);
      await orm.users.create({
        data: { id: "u1", name: "Alice", email: "alice@example.com" },
      });
      await orm.users.create({
        data: { id: "u2", name: "Bob", email: "bob@example.com" },
      });

      await orm.users.findMany();

      expect(beforeTableName).toBe("users");
      expect(afterTableName).toBe("users");
      expect(afterRowCount).toBe(2);

      await orm.$raw.close();
    });

    test("throwing from a hook aborts the operation", async () => {
      const orm = createOrm({
        client: new Bun.SQL(":memory:"),
        tables: { users: usersTable },
        hooks: {
          beforeCreate() {
            throw new Error("blocked");
          },
        },
      });

      await createUsersSchema(orm.$raw);

      await expect(
        orm.users.create({
          data: { id: "u1", name: "Alice", email: "alice@example.com" },
        }),
      ).rejects.toThrow("blocked");

      const rows = await orm.users.findMany();
      expect(rows).toHaveLength(0);

      await orm.$raw.close();
    });

    test("throwing from a hook inside $transaction rolls back", async () => {
      const orm = createOrm({
        client: new Bun.SQL(":memory:"),
        tables: { users: usersTable },
        hooks: {
          afterCreate() {
            throw new Error("rollback");
          },
        },
      });

      await createUsersSchema(orm.$raw);

      await expect(
        orm.$transaction(async (tx) => {
          await tx.users.create({
            data: { id: "u1", name: "Alice", email: "alice@example.com" },
          });
        }),
      ).rejects.toThrow("rollback");

      const rows = await orm.users.findMany();
      expect(rows).toHaveLength(0);

      await orm.$raw.close();
    });

    test("global then own-table beforeCreate hooks modify options without mutating the caller's", async () => {
      const callOrder: string[] = [];

      const orm = createOrm({
        client: new Bun.SQL(":memory:"),
        tables: { users: usersTable, posts: postsTable },
        hooks: {
          beforeCreate(ctx) {
            callOrder.push("global");

            return {
              data: {
                ...ctx.options.data,
                name: "AfterGlobal",
              },
            };
          },
          tables: {
            posts: {
              beforeCreate() {
                callOrder.push("posts");

                return undefined;
              },
            },
            users: {
              beforeCreate(ctx) {
                callOrder.push(`users:${ctx.options.data.name}`);

                return undefined;
              },
            },
          },
        },
      });

      await createUsersSchema(orm.$raw);

      const options = {
        data: { id: "u1", name: "Alice", email: "alice@example.com" },
      };
      const created = await orm.users.create(options);

      expect(callOrder).toEqual(["global", "users:AfterGlobal"]);
      expect(created.name).toBe("AfterGlobal");
      expect(options.data.name).toBe("Alice");

      await orm.$raw.close();
    });

    test("$skipHooks bypasses hooks for a single call", async () => {
      let hookCalls = 0;

      const orm = createOrm({
        client: new Bun.SQL(":memory:"),
        tables: { users: usersTable },
        hooks: {
          beforeCreate() {
            hookCalls += 1;

            throw new Error("should not run");
          },
        },
      });

      await createUsersSchema(orm.$raw);

      const created = await orm.users.create({
        data: { id: "u1", name: "Alice", email: "alice@example.com" },
        $skipHooks: true,
      });

      expect(hookCalls).toBe(0);
      expect(created.name).toBe("Alice");

      await orm.$raw.close();
    });
  });
});
