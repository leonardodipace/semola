import { describe, expect, expectTypeOf, test } from "bun:test";
import { mightThrow, mightThrowSync } from "../../errors/index.js";
import type { SqlClient } from "../client/types.js";
import {
  array,
  bigint,
  boolean,
  date,
  enumType,
  integer,
  json,
  string,
  uuid,
} from "../column/index.js";
import {
  integrationAdapters,
  PG_ID,
  PG_ID_2,
  PG_ID_3,
} from "../integration-helpers.js";
import { defineTable } from "../table/index.js";
import { createOrm, many, manyToMany, one } from "./index.js";
import type { OmitConfig } from "./types.js";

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
      "CREATE TABLE users (id UUID PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, is_active BOOLEAN NOT NULL, created_at TIMESTAMP NOT NULL)",
    posts:
      "CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT NOT NULL, author_id UUID NOT NULL)",
    meta: "CREATE TABLE meta (id TEXT PRIMARY KEY, payload JSONB NOT NULL)",
    notes: "CREATE TABLE notes (id TEXT PRIMARY KEY, user_id UUID)",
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

      const ids = await orm.users.aggregate({
        _min: { id: true },
        _max: { id: true },
      });

      expect(ids._min.id).toBe(id);
      expect(ids._max.id).toBe(id2);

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

  test("groupBy keeps a column named like an aggregate apart from the aggregate", async () => {
    const aggregateLike = "_count__id";
    const scores = defineTable({
      sqlName: "scores",
      columns: {
        id: string("id").primaryKey().notNull(),
        // biome-ignore lint/style/useNamingConvention: the name mimics an aggregate alias on purpose
        _count__id: integer("count_id").notNull(),
      },
    });
    const orm = createOrm({
      client: new Bun.SQL(":memory:"),
      tables: { scores },
    });

    await orm.$raw.unsafe(
      "CREATE TABLE scores (id TEXT PRIMARY KEY, count_id INTEGER NOT NULL)",
    );
    await orm.scores.createMany({
      data: [
        { id: "a", [aggregateLike]: 7 },
        { id: "b", [aggregateLike]: 7 },
      ],
    });

    const groups = await orm.scores.groupBy({
      by: [aggregateLike],
      _count: { id: true },
    });
    const [empty] = await mightThrow(orm.scores.aggregate({ _sum: {} }));

    expect(groups).toEqual([{ [aggregateLike]: 7, _count: { id: 2 } }]);
    expect(empty?.message).toBe(
      "_sum needs at least one column on table scores",
    );

    await orm.$raw.close();
  });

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

const PLANS = ["basic", "pro"] as const;

const appOrgs = defineTable({
  sqlName: "app_orgs",
  columns: {
    id: string("id").primaryKey().notNull(),
    name: string("name").notNull(),
  },
});

const appUsers = defineTable({
  sqlName: "app_users",
  columns: {
    id: string("id").primaryKey().notNull(),
    orgId: string("org_id")
      .notNull()
      .references(() => appOrgs.columns.id),
    name: string("name").notNull(),
    email: string("email").notNull().unique(),
    password: string("password").notNull(),
    tags: array(string("tags")).notNull(),
    plans: array(enumType("plans", PLANS, { pgType: "app_plan" })).notNull(),
    plan: enumType("plan", PLANS, { pgType: "app_plan" }).notNull(),
    createdAt: date("created_at", { precision: 3 }).notNull(),
    updatedAt: date("updated_at")
      .notNull()
      .onUpdate(() => new Date("2030-01-01T00:00:00.000Z")),
    visits: integer("visits").notNull(),
    bytes: bigint("bytes").notNull(),
  },
});

const appRoles = defineTable({
  sqlName: "app_roles",
  columns: {
    id: string("id").primaryKey().notNull(),
    name: string("name").notNull(),
  },
});

const appPermissions = defineTable({
  sqlName: "app_permissions",
  columns: {
    id: string("id").primaryKey().notNull(),
    roleId: string("role_id")
      .notNull()
      .references(() => appRoles.columns.id),
    name: string("name").notNull(),
  },
});

const appRoleToUser = defineTable({
  sqlName: "_RoleToUser",
  columns: {
    roleId: string("A")
      .notNull()
      .references(() => appRoles.columns.id),
    userId: string("B")
      .notNull()
      .references(() => appUsers.columns.id),
  },
  primaryKey: (columns) => [columns.roleId, columns.userId],
});

const appGrants = defineTable({
  sqlName: "app_grants",
  columns: {
    id: string("id").primaryKey().notNull(),
    roleId: string("role_id")
      .notNull()
      .references(() => appRoles.columns.id),
    userId: string("user_id")
      .notNull()
      .references(() => appUsers.columns.id),
  },
});

const appComputers = defineTable({
  sqlName: "app_computers",
  columns: {
    id: string("id").primaryKey().notNull(),
    name: string("name").notNull(),
    userId: string("user_id").references(() => appUsers.columns.id),
    orgId: string("org_id")
      .notNull()
      .references(() => appOrgs.columns.id),
    boughtAt: date("bought_at").notNull(),
    scores: array(integer("scores")),
  },
});

const appTables = {
  orgs: appOrgs,
  users: appUsers,
  roles: appRoles,
  permissions: appPermissions,
  roleToUser: appRoleToUser,
  computers: appComputers,
};

const appRelations = {
  orgs: {
    users: many(() => appUsers),
    computers: many(() => appComputers),
  },
  users: {
    org: one("orgId", () => appOrgs),
    computers: many(() => appComputers),
    roleLinks: many(() => appRoleToUser),
    roles: manyToMany(() => appRoles, {
      through: () => appRoleToUser,
      from: "userId",
      to: "roleId",
    }),
  },
  roles: {
    permissions: many(() => appPermissions),
    users: manyToMany(() => appUsers, {
      through: () => appRoleToUser,
      from: "roleId",
      to: "userId",
    }),
  },
  permissions: { role: one("roleId", () => appRoles) },
  roleToUser: {
    role: one("roleId", () => appRoles),
    user: one("userId", () => appUsers),
  },
  computers: {
    user: one("userId", () => appUsers),
    org: one("orgId", () => appOrgs),
  },
};

const appSchemaSql = {
  sqlite: [
    "CREATE TABLE app_orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
    "CREATE TABLE app_users (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL, tags TEXT NOT NULL, plans TEXT NOT NULL, plan TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, visits INTEGER NOT NULL, bytes INTEGER NOT NULL)",
    "CREATE TABLE app_roles (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
    "CREATE TABLE app_permissions (id TEXT PRIMARY KEY, role_id TEXT NOT NULL, name TEXT NOT NULL)",
    'CREATE TABLE "_RoleToUser" ("A" TEXT NOT NULL, "B" TEXT NOT NULL, PRIMARY KEY ("A", "B"))',
    "CREATE TABLE app_computers (id TEXT PRIMARY KEY, name TEXT NOT NULL, user_id TEXT, org_id TEXT NOT NULL, bought_at TEXT NOT NULL, scores TEXT)",
  ],
  postgres: [
    "CREATE TYPE app_plan AS ENUM ('basic', 'pro')",
    "CREATE TABLE app_orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
    "CREATE TABLE app_users (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL, tags TEXT[] NOT NULL, plans app_plan[] NOT NULL, plan app_plan NOT NULL, created_at TIMESTAMP(3) NOT NULL, updated_at TIMESTAMP NOT NULL, visits INTEGER NOT NULL, bytes BIGINT NOT NULL)",
    "CREATE TABLE app_roles (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
    "CREATE TABLE app_permissions (id TEXT PRIMARY KEY, role_id TEXT NOT NULL, name TEXT NOT NULL)",
    'CREATE TABLE "_RoleToUser" ("A" TEXT NOT NULL, "B" TEXT NOT NULL, PRIMARY KEY ("A", "B"))',
    "CREATE TABLE app_computers (id TEXT PRIMARY KEY, name TEXT NOT NULL, user_id TEXT, org_id TEXT NOT NULL, bought_at TIMESTAMP NOT NULL, scores INTEGER[])",
  ],
} as const;

// Records every statement so tests can assert a read is a single round trip.
const recordStatements = (client: SqlClient) => {
  const statements: string[] = [];
  const recorded: SqlClient = {
    adapter: client.adapter,
    unsafe: (text, params) => {
      statements.push(text);

      return client.unsafe(text, params);
    },
    begin: (fn) => client.begin(fn),
    close: () => client.close(),
  };

  return { client: recorded, statements };
};

const ADA_CREATED_AT = new Date("2025-01-02T03:04:05.678Z");

for (const live of integrationAdapters()) {
  describe(`${live.name} app schema`, () => {
    const open = async () => {
      await live.beforeEach?.();

      const recorder = recordStatements(live.createSql());
      const orm = createOrm({
        client: recorder.client,
        tables: appTables,
        relations: appRelations,
        omit: { users: { password: true } },
      });

      for (const statement of appSchemaSql[live.adapter]) {
        await orm.$raw.unsafe(statement);
      }

      await orm.orgs.createMany({
        data: [
          { id: "o1", name: "Acme" },
          { id: "o2", name: "Globex" },
        ],
      });
      await orm.roles.createMany({
        data: [
          { id: "r1", name: "Admin" },
          { id: "r2", name: "Viewer" },
        ],
      });
      await orm.permissions.createMany({
        data: [
          { id: "p1", roleId: "r1", name: "admin.write" },
          { id: "p2", roleId: "r2", name: "read" },
        ],
      });

      const baseUser = {
        password: "secret",
        updatedAt: new Date("2025-01-01T00:00:00.000Z"),
        visits: 3,
        bytes: 5_000_000_000,
      };

      await orm.users.create({
        data: {
          ...baseUser,
          id: "u1",
          orgId: "o1",
          name: "Ada",
          email: "ada@example.com",
          tags: ["alpha", "beta"],
          plans: ["basic", "pro"],
          plan: "pro",
          createdAt: ADA_CREATED_AT,
          roles: { connect: [{ id: "r1" }] },
        },
      });
      await orm.users.create({
        data: {
          ...baseUser,
          id: "u2",
          orgId: "o1",
          name: "Bob",
          email: "bob@example.com",
          tags: [],
          plans: ["basic"],
          plan: "basic",
          createdAt: new Date("2025-02-01T00:00:00.000Z"),
          roles: { connect: [{ id: "r2" }] },
        },
      });
      await orm.users.create({
        data: {
          ...baseUser,
          id: "u3",
          orgId: "o2",
          name: "Cy",
          email: "CY@Example.com",
          tags: ["beta"],
          plans: [],
          plan: "basic",
          createdAt: new Date("2025-03-01T00:00:00.000Z"),
          roles: { connect: [{ id: "r1" }] },
        },
      });

      const boughtAt = new Date("2024-06-01T12:00:00.000Z");

      await orm.computers.createMany({
        data: [
          { id: "c1", name: "ada-laptop", userId: "u1", orgId: "o1", boughtAt },
          { id: "c2", name: "bob-laptop", userId: "u2", orgId: "o1", boughtAt },
          { id: "c3", name: "cy-laptop", userId: "u3", orgId: "o2", boughtAt },
          { id: "c4", name: "spare", userId: null, orgId: "o1", boughtAt },
        ],
      });

      recorder.statements.length = 0;

      return { orm, statements: recorder.statements };
    };

    const ids = (rows: Array<{ id: string }>) => {
      return rows.map((row) => row.id).sort();
    };

    test("relation filters nest four levels deep in one statement", async () => {
      const { orm, statements } = await open();

      const orgs = await orm.orgs.findMany({
        where: {
          users: {
            some: {
              roleLinks: {
                some: {
                  role: {
                    is: { permissions: { some: { name: "admin.write" } } },
                  },
                },
              },
            },
          },
        },
      });

      expect(ids(orgs)).toEqual(["o1", "o2"]);
      expect(statements).toHaveLength(1);

      const computers = await orm.computers.findMany({
        where: {
          user: {
            is: { roleLinks: { some: { role: { is: { name: "Admin" } } } } },
          },
        },
      });

      expect(ids(computers)).toEqual(["c1", "c3"]);

      await orm.$raw.close();
    });

    test("relation filters work with every, none, isNot, logical operators and include where", async () => {
      const { orm } = await open();

      const everyAdmin = await orm.orgs.findMany({
        where: { users: { every: { roles: { some: { name: "Admin" } } } } },
      });
      const noViewer = await orm.orgs.findMany({
        where: { users: { none: { roles: { some: { name: "Viewer" } } } } },
      });
      const withoutUser = await orm.computers.findMany({
        where: { user: { is: null } },
      });
      const notAda = await orm.computers.findMany({
        where: { user: { isNot: { name: "Ada" } } },
      });
      const someAda = await orm.computers.findMany({
        where: { user: { some: { name: "Ada" } } },
      });
      const everyAda = await orm.computers.findMany({
        where: { user: { every: { name: "Ada" } } },
      });
      const logical = await orm.computers.findMany({
        where: {
          $or: [
            { user: { is: { name: "Bob" } } },
            { $not: { org: { is: { name: "Acme" } } } },
          ],
        },
      });
      const included = await orm.orgs.findUnique({
        where: { id: "o1" },
        include: {
          users: { where: { roles: { some: { name: "Viewer" } } } },
        },
      });

      expect(ids(everyAdmin)).toEqual(["o2"]);
      expect(ids(noViewer)).toEqual(["o2"]);
      expect(ids(withoutUser)).toEqual(["c4"]);
      expect(ids(notAda)).toEqual(["c2", "c3", "c4"]);
      expect(ids(someAda)).toEqual(["c1"]);
      expect(ids(everyAda)).toEqual(["c1", "c4"]);
      expect(ids(logical)).toEqual(["c2", "c3"]);
      expect(included?.users.map((user) => user.name)).toEqual(["Bob"]);

      await orm.$raw.close();
    });

    test("many-to-many includes, filters and writes go through the join table", async () => {
      const { orm, statements } = await open();

      const byRole = await orm.computers.findMany({
        where: { user: { is: { roles: { some: { name: "Viewer" } } } } },
      });

      expect(ids(byRole)).toEqual(["c2"]);
      expect(statements).toHaveLength(1);

      const ada = await orm.users.findUnique({
        where: { id: "u1" },
        include: { roles: { include: { permissions: true } } },
      });

      expect(ada?.roles.map((role) => role.name)).toEqual(["Admin"]);
      expect(ada?.roles[0]?.permissions.map((p) => p.name)).toEqual([
        "admin.write",
      ]);

      const updated = await orm.users.update({
        where: { id: "u1" },
        data: { roles: { connect: [{ id: "r2" }] } },
        include: { roles: { orderBy: { name: "asc" } } },
      });

      expect(updated.roles.map((role) => role.name)).toEqual([
        "Admin",
        "Viewer",
      ]);

      const disconnected = await orm.users.update({
        where: { id: "u1" },
        data: { roles: { disconnect: [{ id: "r1" }] } },
        include: { roles: true },
      });

      expect(disconnected.roles.map((role) => role.name)).toEqual(["Viewer"]);

      const reset = await orm.users.update({
        where: { id: "u1" },
        data: { roles: { set: [{ id: "r1" }] } },
        include: { roles: true },
      });

      expect(reset.roles.map((role) => role.name)).toEqual(["Admin"]);

      const link = await orm.roleToUser.findUnique({
        where: { roleId: "r1", userId: "u1" },
      });

      expect(link).toEqual({ roleId: "r1", userId: "u1" });

      await orm.roleToUser.delete({ where: { roleId: "r1", userId: "u1" } });

      expect(await orm.roleToUser.count({ where: { userId: "u1" } })).toBe(0);

      await orm.$raw.close();
    });

    test("count, aggregate and groupBy accept relation filters", async () => {
      const { orm } = await open();

      const admins = await orm.users.count({
        where: { roles: { some: { name: "Admin" } } },
      });
      const all = await orm.computers.count();
      const stats = await orm.users.aggregate({
        where: { orgId: "o1" },
        _count: true,
        _sum: { visits: true },
        _min: { createdAt: true },
        _max: { name: true },
      });
      const groups = await orm.users.groupBy({
        by: ["orgId"],
        where: { plan: "basic" },
        _count: true,
        orderBy: { orgId: "asc" },
      });

      expect(admins).toBe(2);
      expect(all).toBe(4);
      expect(stats._count).toBe(2);
      expect(stats._sum.visits).toBe(6);
      expect(stats._min.createdAt).toEqual(ADA_CREATED_AT);
      expect(stats._max.name).toBe("Bob");
      expect(groups).toEqual([
        { orgId: "o1", _count: 1 },
        { orgId: "o2", _count: 1 },
      ]);

      await orm.$raw.close();
    });

    test("upsert inserts or updates in one statement", async () => {
      const { orm, statements } = await open();

      const updated = await orm.users.upsert({
        where: { email: "ada@example.com" },
        create: {
          id: "u9",
          orgId: "o1",
          name: "Never",
          email: "ada@example.com",
          password: "x",
          tags: [],
          plans: [],
          plan: "basic",
          createdAt: new Date(),
          updatedAt: new Date(),
          visits: 0,
          bytes: 0,
        },
        update: { name: "Ada Lovelace" },
      });

      expect(statements).toHaveLength(1);
      expect(updated.id).toBe("u1");
      expect(updated.name).toBe("Ada Lovelace");
      expect(updated.updatedAt).toEqual(new Date("2030-01-01T00:00:00.000Z"));

      const created = await orm.users.upsert({
        where: { email: "dee@example.com" },
        create: {
          id: "u4",
          orgId: "o2",
          name: "Dee",
          email: "dee@example.com",
          password: "x",
          tags: ["x"],
          plans: ["pro"],
          plan: "pro",
          createdAt: ADA_CREATED_AT,
          updatedAt: ADA_CREATED_AT,
          visits: 1,
          bytes: 1,
        },
        update: { name: "Never" },
      });

      expect(statements).toHaveLength(2);
      expect(created.name).toBe("Dee");
      expect(created.plans).toEqual(["pro"]);

      await orm.$raw.close();
    });

    test("included relations keep dates, numbers and arrays typed at every level", async () => {
      const { orm } = await open();

      const org = await orm.orgs.findUnique({
        where: { id: "o1" },
        include: {
          computers: {
            orderBy: { id: "asc" },
            include: { user: { include: { org: true } } },
          },
        },
      });
      const ada = org?.computers[0]?.user;

      expect(org?.computers[0]?.boughtAt).toEqual(
        new Date("2024-06-01T12:00:00.000Z"),
      );
      expect(ada?.createdAt).toEqual(ADA_CREATED_AT);
      expect(ada?.visits).toBe(3);
      expect(ada?.bytes).toBe(5_000_000_000);
      expect(ada?.tags).toEqual(["alpha", "beta"]);
      expect(ada?.plans).toEqual(["basic", "pro"]);
      expect(ada?.org?.name).toBe("Acme");
      expect(org?.computers[2]?.user).toBeNull();

      const top = await orm.users.findUnique({ where: { id: "u1" } });

      expect(top?.plans).toEqual(["basic", "pro"]);
      expect(top?.tags).toEqual(["alpha", "beta"]);
      expect(top?.bytes).toBe(5_000_000_000);

      await orm.$raw.close();
    });

    test("timestamps read as UTC on every driver when the process is not on UTC", async () => {
      const { orm } = await open();
      const previous = process.env.TZ;

      process.env.TZ = "America/New_York";

      const [error] = await mightThrow(
        (async () => {
          const user = await orm.users.findUnique({ where: { id: "u1" } });
          const created = await orm.computers.create({
            data: {
              id: "c9",
              name: "tz",
              orgId: "o1",
              boughtAt: ADA_CREATED_AT,
            },
          });
          const stats = await orm.users.aggregate({
            _min: { createdAt: true },
          });
          const groups = await orm.computers.groupBy({
            by: ["boughtAt"],
            where: { id: "c9" },
            _count: true,
          });
          const nested = await orm.computers.findUnique({
            where: { id: "c1" },
            include: { user: true },
          });

          expect(user?.createdAt).toEqual(ADA_CREATED_AT);
          expect(created.boughtAt).toEqual(ADA_CREATED_AT);
          expect(stats._min.createdAt).toEqual(ADA_CREATED_AT);
          expect(groups).toEqual([{ boughtAt: ADA_CREATED_AT, _count: 1 }]);
          expect(nested?.user?.createdAt).toEqual(ADA_CREATED_AT);
        })(),
      );

      // Assigning undefined would store the string "undefined".
      if (previous === undefined) delete process.env.TZ;

      if (previous !== undefined) process.env.TZ = previous;

      await orm.$raw.close();

      if (error) throw error;
    });

    test("not, insensitive mode and array operators filter rows", async () => {
      const { orm } = await open();

      const notAda = await orm.users.findMany({
        where: { name: { not: "Ada" } },
      });
      const withUser = await orm.computers.findMany({
        where: { userId: { not: null } },
      });
      const notIn = await orm.users.findMany({
        where: { name: { not: { in: ["Ada", "Bob"] } } },
      });
      const insensitive = await orm.users.findMany({
        where: { email: { equals: "cy@example.COM", mode: "insensitive" } },
      });
      const containsInsensitive = await orm.users.findMany({
        where: { name: { contains: "AD", mode: "insensitive" } },
      });
      const has = await orm.users.findMany({
        where: { tags: { has: "beta" } },
      });
      const hasSome = await orm.users.findMany({
        where: { plans: { hasSome: ["pro"] } },
      });
      const hasEvery = await orm.users.findMany({
        where: { tags: { hasEvery: ["alpha", "beta"] } },
      });
      const empty = await orm.users.findMany({
        where: { plans: { isEmpty: true } },
      });
      const enumHas = await orm.users.findMany({
        where: { plans: { has: "basic" }, plan: { not: "pro" } },
      });

      expect(ids(notAda)).toEqual(["u2", "u3"]);
      expect(ids(withUser)).toEqual(["c1", "c2", "c3"]);
      expect(ids(notIn)).toEqual(["u3"]);
      expect(ids(insensitive)).toEqual(["u3"]);
      expect(ids(containsInsensitive)).toEqual(["u1"]);
      expect(ids(has)).toEqual(["u1", "u3"]);
      expect(ids(hasSome)).toEqual(["u1"]);
      expect(ids(hasEvery)).toEqual(["u1"]);
      expect(ids(empty)).toEqual(["u3"]);
      expect(ids(enumHas)).toEqual(["u2"]);

      await orm.$raw.close();
    });

    test("single-row includes load in one statement with pagination and ordering", async () => {
      const { orm, statements } = await open();

      const computers = await orm.computers.findMany({
        where: { orgId: "o1" },
        orderBy: { name: "desc" },
        take: 2,
        include: {
          user: { include: { org: true, roles: true } },
          org: { select: { name: true } },
        },
      });

      expect(statements).toHaveLength(1);
      expect(computers.map((computer) => computer.name)).toEqual([
        "spare",
        "bob-laptop",
      ]);
      expect(computers[0]?.user).toBeNull();
      expect(computers[1]?.user?.org?.name).toBe("Acme");
      expect(computers[1]?.user?.roles.map((role) => role.name)).toEqual([
        "Viewer",
      ]);
      expect(computers[1]?.org).toEqual({ name: "Acme" });

      await orm.$raw.close();
    });

    test("$scope ANDs rules into reads, writes, relation filters and includes", async () => {
      const { orm } = await open();
      const forOrg = orm.$scope({
        computers: (ctx: { orgId: string }) => ({ orgId: ctx.orgId }),
        users: (ctx: { orgId: string }) => ({ orgId: ctx.orgId }),
      });
      const acme = forOrg({ orgId: "o1" });

      const computers = await acme.computers.findMany();
      const count = await acme.users.count();
      const viaRelation = await acme.orgs.findMany({
        where: { users: { some: { name: "Cy" } } },
      });
      const included = await acme.orgs.findUnique({
        where: { id: "o2" },
        include: { users: true },
      });
      const hidden = await acme.users.findUnique({ where: { id: "u3" } });
      const updated = await acme.users.updateMany({
        where: {},
        data: { visits: 10 },
      });
      const deleted = await acme.computers.deleteMany({
        where: { name: "cy-laptop" },
      });

      expect(ids(computers)).toEqual(["c1", "c2", "c4"]);
      expect(count).toBe(2);
      expect(viaRelation).toEqual([]);
      expect(included?.users).toEqual([]);
      expect(hidden).toBeNull();
      expect(ids(updated)).toEqual(["u1", "u2"]);
      expect(deleted).toEqual([]);
      expect(await orm.computers.count()).toBe(4);

      const inTransaction = await acme.$transaction((tx) => {
        return tx.users.count();
      });

      expect(inTransaction).toBe(2);

      await orm.$raw.close();
    });

    test("global omit hides columns everywhere unless selected", async () => {
      const { orm } = await open();

      const user = await orm.users.findUnique({ where: { id: "u1" } });
      const nested = await orm.orgs.findUnique({
        where: { id: "o1" },
        include: { users: true },
      });
      const selected = await orm.users.findUnique({
        where: { id: "u1" },
        select: { id: true, password: true },
      });

      expect(user?.id).toBe("u1");
      expect(nested?.users[0]).toHaveProperty("id");
      expect(user).not.toHaveProperty("password");
      expect(nested?.users[0]).not.toHaveProperty("password");
      expect(selected).toEqual({ id: "u1", password: "secret" });

      expectTypeOf(selected).toEqualTypeOf<{
        id: string;
        password: string;
      } | null>();

      if (user) {
        // @ts-expect-error password is omitted globally
        user.password;
      }

      const omit: OmitConfig<typeof appTables> = { users: { password: true } };
      const widened = createOrm({
        client: orm.$raw,
        tables: appTables,
        relations: appRelations,
        omit,
      });
      const loose = await widened.users.findUnique({ where: { id: "u1" } });

      expect(loose?.id).toBe("u1");

      if (loose) {
        expectTypeOf(loose.id).toEqualTypeOf<string | undefined>();
      }

      await orm.$raw.close();
    });

    test("onUpdate fills columns on update and updateMany", async () => {
      const { orm } = await open();
      const stamped = new Date("2030-01-01T00:00:00.000Z");

      const updated = await orm.users.update({
        where: { id: "u1" },
        data: { name: "Ada L" },
      });
      const many = await orm.users.updateMany({
        where: { orgId: "o2" },
        data: { visits: 9 },
      });
      const explicit = await orm.users.update({
        where: { id: "u2" },
        data: { updatedAt: ADA_CREATED_AT },
      });

      expect(updated.updatedAt).toEqual(stamped);
      expect(many[0]?.updatedAt).toEqual(stamped);
      expect(explicit.updatedAt).toEqual(ADA_CREATED_AT);

      await orm.$raw.close();
    });

    test("nullable integer arrays keep NULL, read as plain arrays and filter NULL like Postgres", async () => {
      const { orm } = await open();

      await orm.computers.update({
        where: { id: "c1" },
        data: { scores: [1, 2] },
      });

      const [scored] = await orm.computers.findMany({ where: { id: "c1" } });
      const notHas = await orm.computers.findMany({
        where: { $not: { scores: { has: 1 } } },
      });
      const hasEveryEmpty = await orm.computers.findMany({
        where: { scores: { hasEvery: [] } },
      });
      const notNull = await orm.computers.findMany({
        where: { scores: { not: null } },
      });
      const cleared = await orm.computers.update({
        where: { id: "c1" },
        data: { scores: null },
      });
      const unset = await orm.computers.findMany({
        where: { scores: { equals: null } },
      });

      expect(Array.isArray(scored?.scores)).toBe(true);
      expect(scored?.scores).toEqual([1, 2]);
      expect(notHas).toEqual([]);
      expect(ids(hasEveryEmpty)).toEqual(["c1"]);
      expect(ids(notNull)).toEqual(["c1"]);
      expect(cleared.scores).toBeNull();
      expect(ids(unset)).toEqual(["c1", "c2", "c3", "c4"]);

      await orm.$raw.close();
    });

    test("$scope rules fail closed and are fixed when the scoped client is built", async () => {
      const { orm } = await open();
      const forOrg = orm.$scope({
        users: (ctx: { orgId?: string }) => ({
          org: { is: { id: ctx.orgId } },
        }),
      });
      const fromContext = orm.$scope({
        users: (ctx: { where?: { orgId: string } }) => {
          return ctx.where as { orgId: string };
        },
      });

      const [nested] = mightThrowSync(() => forOrg({}));
      const [whole] = mightThrowSync(() => fromContext({}));
      const context = { orgId: "o1" };
      const acme = forOrg(context);

      context.orgId = "o2";

      const forOrgs = orm.$scope({
        users: (ctx: { orgIds: string[] }) => ({ orgId: { in: ctx.orgIds } }),
      });
      const orgIds = ["o1"];
      const listed = forOrgs({ orgIds });

      orgIds.push("o2");

      const users = await acme.users.findMany();
      const listedCount = await listed.users.count();
      const exposesRaw = await acme.$transaction(async (tx) => "$raw" in tx);

      expect(nested?.message).toContain("undefined at users.org.is.id");
      expect(whole?.message).toContain("must return a where object");
      expect(ids(users)).toEqual(["u1", "u2"]);
      expect(listedCount).toBe(2);
      expect(exposesRaw).toBe(false);

      await orm.$raw.close();
    });

    test("many-to-many writes keep links the caller cannot see or address", async () => {
      const { orm } = await open();

      await orm.users.update({
        where: { id: "u1" },
        data: { roles: { connect: [{ id: "r2" }] } },
      });

      const adminsOnly = orm.$scope({ roles: () => ({ name: "Admin" }) })({});

      await adminsOnly.users.update({
        where: { id: "u1" },
        data: { roles: { set: [{ id: "r1" }] } },
      });

      const hiddenIds = createOrm({
        client: orm.$raw,
        tables: appTables,
        relations: appRelations,
        omit: { roles: { id: true } },
      });

      await hiddenIds.users.update({
        where: { id: "u1" },
        data: { roles: { disconnect: [{ id: "r1" }] } },
      });

      const links = await orm.roleToUser.findMany({ where: { userId: "u1" } });

      expect(links.map((link) => link.roleId)).toEqual(["r2"]);

      await orm.$raw.close();
    });

    test("connecting a link the join table scope hides is a no-op, not an error", async () => {
      const { orm } = await open();
      const viewersOnly = orm.$scope({
        roleToUser: () => ({ roleId: "r2" }),
      })({});

      await viewersOnly.users.update({
        where: { id: "u1" },
        data: { roles: { connect: [{ id: "r1" }] } },
      });

      const links = await orm.roleToUser.findMany({ where: { userId: "u1" } });

      expect(links.map((link) => link.roleId)).toEqual(["r1"]);

      await orm.$raw.close();
    });

    test("connecting a link the scope hides on a surrogate-key join table adds no duplicate", async () => {
      const { orm } = await open();
      const db = createOrm({
        client: orm.$raw,
        tables: { ...appTables, grants: appGrants },
        relations: {
          ...appRelations,
          users: {
            ...appRelations.users,
            grants: manyToMany(() => appRoles, {
              through: () => appGrants,
              from: "userId",
              to: "roleId",
            }),
          },
        },
      });

      await db.$raw.unsafe(
        "CREATE TABLE app_grants (id TEXT PRIMARY KEY, role_id TEXT NOT NULL, user_id TEXT NOT NULL)",
      );
      await db.grants.create({
        data: { id: "g1", roleId: "r1", userId: "u1" },
      });

      const viewersOnly = db.$scope({ grants: () => ({ roleId: "r2" }) })({});

      await viewersOnly.users.update({
        where: { id: "u1" },
        data: { grants: { connect: [{ id: "r1" }] } },
      });

      expect(await db.grants.count({ where: { userId: "u1" } })).toBe(1);

      await orm.$raw.close();
    });

    test("rejects an omit that leaves a table without columns", async () => {
      const { orm } = await open();

      const [error] = mightThrowSync(() => {
        return createOrm({
          client: orm.$raw,
          tables: appTables,
          relations: appRelations,
          omit: { roleToUser: { roleId: true, userId: true } },
        });
      });

      expect(error?.message).toBe("omit leaves no columns on roleToUser");

      await orm.$raw.close();
    });

    test("concurrent many-to-many connects of the same link all succeed", async () => {
      const { orm } = await open();

      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () => {
          return orm.users.update({
            where: { id: "u2" },
            data: { roles: { connect: [{ id: "r1" }] } },
          });
        }),
      );

      expect(results.map((result) => result.status)).not.toContain("rejected");
      expect(await orm.roleToUser.count({ where: { userId: "u2" } })).toBe(2);

      await orm.$raw.close();
    });

    test("failed many-to-many write rolls the parent row back", async () => {
      const { orm } = await open();

      const [error] = await mightThrow(
        orm.users.create({
          data: {
            id: "u7",
            orgId: "o1",
            name: "Dup",
            email: "dup@example.com",
            password: "x",
            tags: [],
            plans: [],
            plan: "basic",
            createdAt: ADA_CREATED_AT,
            updatedAt: ADA_CREATED_AT,
            visits: 0,
            bytes: 0,
            roles: { connect: [{ id: "r1" }, { id: "missing-role" }] },
          },
        }),
      );

      const [missing] = await mightThrow(
        orm.users.update({
          where: { id: "nobody" },
          data: { roles: { connect: [{ id: "r1" }] } },
        }),
      );

      const [setError] = await mightThrow(
        orm.users.update({
          where: { id: "u1" },
          data: { roles: { set: [{ id: "missing-role" }] } },
        }),
      );

      expect(error).toBeInstanceOf(Error);
      expect(missing).toBeInstanceOf(Error);
      expect(setError).toBeInstanceOf(Error);
      expect(await orm.users.findUnique({ where: { id: "u7" } })).toBeNull();
      expect(await orm.roleToUser.count({ where: { userId: "u7" } })).toBe(0);
      expect(await orm.roleToUser.count({ where: { userId: "u1" } })).toBe(1);
      expect(await orm.roleToUser.count({ where: { userId: "nobody" } })).toBe(
        0,
      );

      await orm.$raw.close();
    });

    test("$scope rejects update, delete and upsert on rows outside the scope", async () => {
      const { orm } = await open();
      const acme = orm.$scope({
        users: (ctx: { orgId: string }) => ({ orgId: ctx.orgId }),
      })({ orgId: "o1" });

      const [updateError] = await mightThrow(
        acme.users.update({ where: { id: "u3" }, data: { name: "Hacked" } }),
      );
      const [deleteError] = await mightThrow(
        acme.users.delete({ where: { id: "u3" } }),
      );
      const [upsertError] = await mightThrow(
        acme.users.upsert({
          where: { email: "CY@Example.com" },
          create: {
            id: "u8",
            orgId: "o1",
            name: "Cy2",
            email: "CY@Example.com",
            password: "x",
            tags: [],
            plans: [],
            plan: "basic",
            createdAt: ADA_CREATED_AT,
            updatedAt: ADA_CREATED_AT,
            visits: 0,
            bytes: 0,
          },
          update: { name: "Hacked" },
        }),
      );

      expect(updateError?.message).toContain("Record not found");
      expect(deleteError?.message).toContain("Record not found");
      expect(upsertError?.message).toContain(
        "conflicts with a row its where or scope excludes",
      );

      const cy = await orm.users.findUnique({ where: { id: "u3" } });

      expect(cy?.name).toBe("Cy");

      await orm.$raw.close();
    });

    test("$scope on a many-to-many target filters includes and some filters", async () => {
      const { orm } = await open();
      const adminsOnly = orm.$scope({
        roles: (ctx: { name: string }) => ({ name: ctx.name }),
      })({ name: "Admin" });

      const bob = await adminsOnly.users.findUnique({
        where: { id: "u2" },
        include: { roles: true },
      });
      const viewers = await adminsOnly.users.findMany({
        where: { roles: { some: { name: "Viewer" } } },
      });
      const noAdmin = await adminsOnly.users.findMany({
        where: { roles: { none: {} } },
      });

      expect(bob?.roles).toEqual([]);
      expect(viewers).toEqual([]);
      expect(ids(noAdmin)).toEqual(["u2"]);

      await orm.$raw.close();
    });

    test("$scope contexts do not leak between scoped clients used concurrently", async () => {
      const { orm } = await open();
      const forOrg = orm.$scope({
        users: (ctx: { orgId: string }) => ({ orgId: ctx.orgId }),
      });
      const acme = forOrg({ orgId: "o1" });
      const globex = forOrg({ orgId: "o2" });

      const [a, g, a2] = await Promise.all([
        acme.users.findMany(),
        globex.users.findMany(),
        acme.users.count(),
      ]);

      expect(ids(a)).toEqual(["u1", "u2"]);
      expect(ids(g)).toEqual(["u3"]);
      expect(a2).toBe(2);

      await orm.$raw.close();
    });

    test("global omit hides columns from write results and includes", async () => {
      const { orm } = await open();

      const created = await orm.users.create({
        data: {
          id: "u5",
          orgId: "o1",
          name: "Eve",
          email: "eve@example.com",
          password: "x",
          tags: [],
          plans: [],
          plan: "basic",
          createdAt: ADA_CREATED_AT,
          updatedAt: ADA_CREATED_AT,
          visits: 0,
          bytes: 0,
        },
      });
      const updated = await orm.users.update({
        where: { id: "u5" },
        data: { name: "Eve2" },
      });
      const upserted = await orm.users.upsert({
        where: { email: "eve@example.com" },
        create: {
          id: "u6",
          orgId: "o1",
          name: "n",
          email: "eve@example.com",
          password: "x",
          tags: [],
          plans: [],
          plan: "basic",
          createdAt: ADA_CREATED_AT,
          updatedAt: ADA_CREATED_AT,
          visits: 0,
          bytes: 0,
        },
        update: { name: "Eve3" },
      });
      const many = await orm.users.updateMany({
        where: { id: "u5" },
        data: { visits: 1 },
      });
      const deleted = await orm.users.delete({ where: { id: "u5" } });
      const first = await orm.users.findFirst({ where: { id: "u1" } });
      const viaRole = await orm.roles.findUnique({
        where: { id: "r1" },
        include: { users: true },
      });
      const viaLink = await orm.roleToUser.findFirst({
        where: { roleId: "r1" },
        include: { user: true },
      });

      for (const row of [created, updated, upserted, many[0], deleted, first]) {
        expect(row).toHaveProperty("id");
        expect(row).not.toHaveProperty("password");
      }

      expect(viaRole?.users[0]).toHaveProperty("id");
      expect(viaLink?.user).toHaveProperty("id");
      expect(viaRole?.users[0]).not.toHaveProperty("password");
      expect(viaLink?.user).not.toHaveProperty("password");

      await orm.$raw.close();
    });

    test("single-row include honors cursor, distinct and skip together with where on the include", async () => {
      const { orm, statements } = await open();

      const paged = await orm.computers.findMany({
        orderBy: { id: "asc" },
        cursor: { id: "c2" },
        skip: 1,
        take: 1,
        include: { user: { where: { name: "Cy" } } },
      });

      expect(statements).toHaveLength(1);
      expect(paged.map((row) => row.id)).toEqual(["c3"]);
      expect(paged[0]?.user?.name).toBe("Cy");

      const distinct = await orm.computers.findMany({
        distinct: ["orgId"],
        orderBy: { orgId: "asc" },
        include: { org: true },
      });

      expect(distinct.map((row) => row.org?.id)).toEqual(["o1", "o2"]);

      await orm.$raw.close();
    });

    test("an empty $or branch keeps later parameters aligned with their placeholders", async () => {
      const { orm } = await open();

      const rows = await orm.users.findMany({
        where: {
          $or: [{ name: "Ada" }, {}],
          email: "bob@example.com",
        },
      });
      const nested = await orm.orgs.findMany({
        where: {
          users: { some: { $or: [{ name: "Ada" }, {}] } },
          name: "Globex",
        },
      });

      expect(ids(rows)).toEqual(["u2"]);
      expect(ids(nested)).toEqual(["o2"]);

      await orm.$raw.close();
    });

    test("$scope rules that filter through each other's relations throw a clear error", async () => {
      const { orm } = await open();
      const mutual = orm.$scope({
        users: () => ({ computers: { some: {} } }),
        computers: () => ({ user: { is: {} } }),
      })({});

      const [error] = await mightThrow(mutual.users.findMany());

      expect(error?.message).toContain(
        "$scope rules that filter through each other",
      );

      await orm.$raw.close();
    });

    test("upsert never inserts a row that differs from the unique key it was asked to match", async () => {
      const { orm } = await open();

      const [error] = await mightThrow(
        orm.users.upsert({
          where: { email: "ada@example.com" },
          create: {
            id: "u11",
            orgId: "o1",
            name: "Other",
            email: "other@example.com",
            password: "x",
            tags: [],
            plans: [],
            plan: "basic",
            createdAt: ADA_CREATED_AT,
            updatedAt: ADA_CREATED_AT,
            visits: 0,
            bytes: 0,
          },
          update: { name: "Ada Lovelace" },
        }),
      );

      expect(error).toBeInstanceOf(Error);
      expect(await orm.users.count()).toBe(3);

      await orm.$raw.close();
    });

    test("array columns keep quotes, commas, braces, backslashes and empty strings", async () => {
      const { orm } = await open();
      const tags = [
        'a"b',
        "c,d",
        "{x}",
        "",
        "NULL",
        "back\\slash",
        " pad ",
        "é",
      ];

      await orm.users.update({ where: { id: "u2" }, data: { tags } });

      const direct = await orm.users.findUnique({ where: { id: "u2" } });
      const nested = await orm.orgs.findUnique({
        where: { id: "o1" },
        include: { users: { where: { id: "u2" } } },
      });
      const has = await orm.users.findMany({
        where: { tags: { has: 'a"b' } },
      });
      const hasEvery = await orm.users.findMany({
        where: { tags: { hasEvery: ["c,d", "back\\slash"] } },
      });

      expect(direct?.tags).toEqual(tags);
      expect(nested?.users[0]?.tags).toEqual(tags);
      expect(ids(has)).toEqual(["u2"]);
      expect(ids(hasEvery)).toEqual(["u2"]);

      await orm.$raw.close();
    });

    test("insensitive equals escapes wildcards and backslashes", async () => {
      const { orm } = await open();

      await orm.orgs.createMany({
        data: [
          { id: "w1", name: "100%_Done" },
          { id: "w2", name: "100xxDone" },
          { id: "w3", name: "a\\B" },
        ],
      });

      const wildcard = await orm.orgs.findMany({
        where: { name: { equals: "100%_done", mode: "insensitive" } },
      });
      const slash = await orm.orgs.findMany({
        where: { name: { equals: "A\\b", mode: "insensitive" } },
      });
      const notWildcard = await orm.orgs.findMany({
        where: { name: { startsWith: "100", not: "100%_Done" } },
      });
      const outerMode = await orm.orgs.findMany({
        where: { name: { not: { contains: "DONE" }, mode: "insensitive" } },
      });

      expect(ids(wildcard)).toEqual(["w1"]);
      expect(ids(slash)).toEqual(["w3"]);
      expect(ids(notWildcard)).toEqual(["w2"]);
      expect(ids(outerMode)).toEqual(["o1", "o2", "w3"]);

      await orm.$raw.close();
    });

    test("bigint and integer columns filter, sum and write beyond 32 bits", async () => {
      const { orm } = await open();

      const big = await orm.users.findMany({
        where: { bytes: { gt: 4_000_000_000 } },
      });
      const exact = await orm.users.findMany({
        where: { bytes: { in: [5_000_000_000] }, visits: { between: [1, 3] } },
      });
      const updated = await orm.users.update({
        where: { id: "u1" },
        data: { bytes: -6_000_000_000 },
      });
      const stats = await orm.users.aggregate({
        _sum: { bytes: true },
        _avg: { visits: true },
        _max: { bytes: true },
      });
      const [overflow] = await mightThrow(
        orm.users.update({
          where: { id: "u2" },
          data: { visits: 3_000_000_000 },
        }),
      );

      expect(ids(big)).toEqual(["u1", "u2", "u3"]);
      expect(ids(exact)).toEqual(["u1", "u2", "u3"]);
      expect(updated.bytes).toBe(-6_000_000_000);
      expect(stats._sum.bytes).toBe(4_000_000_000);
      expect(stats._avg.visits).toBe(3);
      expect(stats._max.bytes).toBe(5_000_000_000);

      if (live.adapter === "postgres") {
        expect(overflow).toBeInstanceOf(Error);
      }

      await orm.$raw.close();
    });

    test("relation writes inside a caller transaction roll back with it", async () => {
      const { orm } = await open();

      const [error] = await mightThrow(
        orm.$transaction(async (tx) => {
          await tx.users.update({
            where: { id: "u1" },
            data: { roles: { set: [{ id: "r2" }] } },
          });

          throw new Error("abort");
        }),
      );
      const ada = await orm.users.findUnique({
        where: { id: "u1" },
        include: { roles: true },
      });

      expect(error?.message).toBe("abort");
      expect(ada?.roles.map((role) => role.name)).toEqual(["Admin"]);

      await orm.$raw.close();
    });

    test("$scope applies to an include through a one() relation inside a lateral join", async () => {
      const { orm } = await open();
      const hideBob = orm.$scope({
        users: () => ({ name: { not: "Bob" } }),
      })({});

      const computers = await hideBob.computers.findMany({
        orderBy: { id: "asc" },
        include: { user: { include: { org: true } } },
      });
      const viaFilter = await hideBob.computers.findMany({
        where: { user: { isNot: { name: "Ada" } } },
      });

      expect(computers.map((computer) => computer.user?.name ?? null)).toEqual([
        "Ada",
        null,
        "Cy",
        null,
      ]);
      expect(ids(viaFilter)).toEqual(["c2", "c3", "c4"]);

      await orm.$raw.close();
    });

    test("single-row includes keep same-named columns unambiguous with skip-only paging", async () => {
      const { orm, statements } = await open();

      const rows = await orm.computers.findMany({
        where: { name: { contains: "laptop" }, id: { not: "c1" } },
        orderBy: { name: "desc" },
        skip: 1,
        include: { user: { select: { name: true } }, org: true },
      });
      const first = await orm.computers.findFirst({
        where: { user: { is: { name: "Bob" } } },
        orderBy: { name: "asc" },
        include: { user: { include: { org: true, roles: true } } },
      });

      expect(statements).toHaveLength(2);
      expect(rows.map((row) => row.name)).toEqual(["bob-laptop"]);
      expect(rows[0]?.user).toEqual({ name: "Bob" });
      expect(first?.user?.org?.name).toBe("Acme");
      expect(first?.user?.roles.map((role) => role.name)).toEqual(["Viewer"]);

      await orm.$raw.close();
    });

    test("rows written outside Semola with microseconds or no fraction parse the same directly and nested", async () => {
      const { orm } = await open();
      const raw =
        live.adapter === "postgres"
          ? [
              "2025-01-02 03:04:05.678912",
              "2025-01-02 03:04:05",
              "2025-01-02 03:04:05.6",
            ]
          : [
              "2025-01-02T03:04:05.678912",
              "2025-01-02T03:04:05",
              "2025-01-02T03:04:05.6",
            ];
      const expected = [
        new Date("2025-01-02T03:04:05.678Z"),
        new Date("2025-01-02T03:04:05.000Z"),
        new Date("2025-01-02T03:04:05.600Z"),
      ];

      for (const [index, value] of raw.entries()) {
        await orm.$raw.unsafe(
          `INSERT INTO app_computers (id, name, org_id, bought_at) VALUES ('m${index}', 'm', 'o1', '${value}')`,
        );
      }

      const direct = await orm.computers.findMany({
        where: { id: { startsWith: "m" } },
        orderBy: { id: "asc" },
      });
      const nested = await orm.orgs.findUnique({
        where: { id: "o1" },
        include: {
          computers: {
            where: { id: { startsWith: "m" } },
            orderBy: { id: "asc" },
          },
        },
      });
      const viaLateral = await orm.computers.findMany({
        where: { id: { startsWith: "m" } },
        orderBy: { id: "asc" },
        include: { org: { include: { computers: { where: { id: "m0" } } } } },
      });

      expect(direct.map((row) => row.boughtAt)).toEqual(expected);
      expect(nested?.computers.map((row) => row.boughtAt)).toEqual(expected);
      expect(viaLateral[0]?.org?.computers[0]?.boughtAt).toEqual(expected[0]);

      await orm.$raw.close();
    });

    test("every does not match an org whose only related row has a NULL in the filtered column", async () => {
      const { orm } = await open();

      await orm.orgs.create({ data: { id: "o3", name: "Initech" } });
      await orm.computers.create({
        data: {
          id: "c5",
          name: "orphan",
          userId: null,
          orgId: "o3",
          boughtAt: ADA_CREATED_AT,
        },
      });

      const every = await orm.orgs.findMany({
        where: { id: "o3", computers: { every: { userId: "u1" } } },
      });
      const none = await orm.orgs.findMany({
        where: { id: "o3", computers: { none: { userId: "u1" } } },
      });

      expect(every).toEqual([]);
      expect(ids(none)).toEqual(["o3"]);

      await orm.$raw.close();
    });

    test("every, none and $not stay two-valued through NULL columns and NULL arrays", async () => {
      const { orm } = await open();

      await orm.orgs.create({ data: { id: "o3", name: "Initech" } });
      await orm.computers.create({
        data: {
          id: "c5",
          name: "orphan",
          userId: null,
          orgId: "o3",
          boughtAt: ADA_CREATED_AT,
        },
      });

      type OrgWhere = NonNullable<
        NonNullable<Parameters<typeof orm.orgs.findMany>[0]>["where"]
      >;
      const only = (computers: OrgWhere["computers"]) => {
        return orm.orgs.findMany({ where: { id: "o3", computers } });
      };
      const everyNot = await only({ every: { userId: { not: "u1" } } });
      const noneNot = await only({ none: { userId: { not: "u1" } } });
      const everyHas = await only({ every: { scores: { has: 1 } } });
      const noneHas = await only({ none: { scores: { has: 1 } } });
      const everyEither = await only({
        every: { $or: [{ userId: "u1" }, { scores: { isEmpty: true } }] },
      });
      const notEveryNot = await orm.orgs.findMany({
        where: {
          id: "o3",
          $not: { computers: { every: { userId: { not: "u1" } } } },
        },
      });

      expect(everyNot).toEqual([]);
      expect(ids(noneNot)).toEqual(["o3"]);
      expect(everyHas).toEqual([]);
      expect(ids(noneHas)).toEqual(["o3"]);
      expect(everyEither).toEqual([]);
      expect(ids(notEveryNot)).toEqual(["o3"]);

      await orm.$raw.close();
    });

    test("scoped set removes visible links when the join table hides its key columns", async () => {
      const { orm } = await open();
      const hiddenLinks = createOrm({
        client: orm.$raw,
        tables: appTables,
        relations: appRelations,
        omit: { roleToUser: { roleId: true } },
      });

      await hiddenLinks.users.update({
        where: { id: "u1" },
        data: { roles: { connect: [{ id: "r2" }] } },
      });

      const adminsOnly = hiddenLinks.$scope({
        roles: () => ({ name: "Admin" }),
      })({});

      await adminsOnly.users.update({
        where: { id: "u1" },
        data: { roles: { set: [] } },
      });

      const links = await orm.roleToUser.findMany({ where: { userId: "u1" } });

      expect(links.map((link) => link.roleId)).toEqual(["r2"]);

      await orm.$raw.close();
    });
  });
}

const lookupOrgs = defineTable({
  sqlName: "lookup_orgs",
  columns: {
    id: string("id").primaryKey().notNull(),
    name: string("name").notNull(),
  },
});

const joinOrg = defineTable({
  sqlName: "join_org",
  columns: {
    id: string("id").primaryKey().notNull(),
    orgId: string("org_id")
      .notNull()
      .references(() => lookupOrgs.columns.id),
  },
});

const splitTarget = defineTable({
  sqlName: "b__c",
  columns: {
    id: string("id").primaryKey().notNull(),
    name: string("name").notNull(),
  },
});

const splitOther = defineTable({
  sqlName: "c",
  columns: {
    id: string("id").primaryKey().notNull(),
    name: string("name").notNull(),
  },
});

const splitHolder = defineTable({
  sqlName: "split_holder",
  columns: {
    id: string("id").primaryKey().notNull(),
    firstId: string("first_id")
      .notNull()
      .references(() => splitTarget.columns.id),
    secondId: string("second_id")
      .notNull()
      .references(() => splitOther.columns.id),
  },
});

for (const live of integrationAdapters()) {
  describe(`${live.name} join alias collisions`, () => {
    test("a table named like a single-row include join alias still loads that include", async () => {
      await live.beforeEach?.();

      const orm = createOrm({
        client: live.createSql(),
        tables: { lookupOrgs, joinOrg },
        relations: { joinOrg: { org: one("orgId", () => lookupOrgs) } },
      });

      await orm.$raw.unsafe(
        "CREATE TABLE lookup_orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
      );
      await orm.$raw.unsafe(
        "CREATE TABLE join_org (id TEXT PRIMARY KEY, org_id TEXT NOT NULL)",
      );
      await orm.lookupOrgs.create({ data: { id: "o1", name: "Acme" } });
      await orm.joinOrg.create({ data: { id: "j1", orgId: "o1" } });

      const rows = await orm.joinOrg.findMany({ include: { org: true } });

      expect(rows[0]?.org?.name).toBe("Acme");

      await orm.$raw.close();
    });

    test("two single-row includes whose relation and table names join into the same alias both load", async () => {
      await live.beforeEach?.();

      const orm = createOrm({
        client: live.createSql(),
        tables: { splitTarget, splitOther, splitHolder },
        relations: {
          splitHolder: {
            a: one("firstId", () => splitTarget),
            // biome-ignore lint/style/useNamingConvention: the double underscore is the collision under test
            a__b: one("secondId", () => splitOther),
          },
        },
      });

      await orm.$raw.unsafe(
        "CREATE TABLE b__c (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
      );
      await orm.$raw.unsafe(
        "CREATE TABLE c (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
      );
      await orm.$raw.unsafe(
        "CREATE TABLE split_holder (id TEXT PRIMARY KEY, first_id TEXT NOT NULL, second_id TEXT NOT NULL)",
      );
      await orm.splitTarget.create({ data: { id: "t1", name: "first" } });
      await orm.splitOther.create({ data: { id: "o1", name: "second" } });
      await orm.splitHolder.create({
        data: { id: "h1", firstId: "t1", secondId: "o1" },
      });

      const rows = await orm.splitHolder.findMany({
        // biome-ignore lint/style/useNamingConvention: the double underscore is the collision under test
        include: { a: true, a__b: true },
      });

      expect(rows[0]?.a?.name).toBe("first");
      expect(rows[0]?.a__b?.name).toBe("second");

      await orm.$raw.close();
    });
  });
}

const staffId = string("id").primaryKey().notNull();

const staff = defineTable({
  sqlName: "staff",
  columns: {
    id: staffId,
    name: string("name").notNull(),
    managerId: string("manager_id").references(() => staffId),
    hiredAt: date("hired_at").notNull(),
  },
});

const follows = defineTable({
  sqlName: "staff_follows",
  columns: {
    followerId: string("follower_id")
      .notNull()
      .references(() => staff.columns.id),
    followeeId: string("followee_id")
      .notNull()
      .references(() => staff.columns.id),
  },
  primaryKey: (columns) => [columns.followerId, columns.followeeId],
});

const tickets = defineTable({
  sqlName: "tickets",
  columns: {
    id: string("id").primaryKey().notNull(),
    authorId: string("author_id")
      .notNull()
      .references(() => staff.columns.id),
    reviewerId: string("reviewer_id").references(() => staff.columns.id),
  },
});

const selfTables = { staff, follows, tickets };

const selfRelations = {
  staff: {
    manager: one("managerId", () => staff),
    reports: many(() => staff),
    following: manyToMany(() => staff, {
      through: () => follows,
      from: "followerId",
      to: "followeeId",
    }),
    followers: manyToMany(() => staff, {
      through: () => follows,
      from: "followeeId",
      to: "followerId",
    }),
  },
  tickets: {
    author: one("authorId", () => staff),
    reviewer: one("reviewerId", () => staff),
  },
};

const selfSchemaSql = {
  sqlite: [
    "CREATE TABLE staff (id TEXT PRIMARY KEY, name TEXT NOT NULL, manager_id TEXT, hired_at TEXT NOT NULL)",
    "CREATE TABLE staff_follows (follower_id TEXT NOT NULL, followee_id TEXT NOT NULL, PRIMARY KEY (follower_id, followee_id))",
    "CREATE TABLE tickets (id TEXT PRIMARY KEY, author_id TEXT NOT NULL, reviewer_id TEXT)",
  ],
  postgres: [
    "CREATE TABLE staff (id TEXT PRIMARY KEY, name TEXT NOT NULL, manager_id TEXT, hired_at TIMESTAMP NOT NULL)",
    "CREATE TABLE staff_follows (follower_id TEXT NOT NULL, followee_id TEXT NOT NULL, PRIMARY KEY (follower_id, followee_id))",
    "CREATE TABLE tickets (id TEXT PRIMARY KEY, author_id TEXT NOT NULL, reviewer_id TEXT)",
  ],
} as const;

for (const live of integrationAdapters()) {
  describe(`${live.name} self relations`, () => {
    const open = async () => {
      await live.beforeEach?.();

      const recorder = recordStatements(live.createSql());
      const orm = createOrm({
        client: recorder.client,
        tables: selfTables,
        relations: selfRelations,
      });

      for (const statement of selfSchemaSql[live.adapter]) {
        await orm.$raw.unsafe(statement);
      }

      const hiredAt = new Date("2020-01-01T00:00:00.000Z");

      await orm.staff.createMany({
        data: [
          { id: "ceo", name: "Ceo", managerId: null, hiredAt },
          { id: "vp", name: "Vp", managerId: "ceo", hiredAt },
          { id: "lead", name: "Lead", managerId: "vp", hiredAt },
          { id: "dev", name: "Dev", managerId: "lead", hiredAt },
        ],
      });
      await orm.follows.createMany({
        data: [
          { followerId: "dev", followeeId: "lead" },
          { followerId: "lead", followeeId: "vp" },
          { followerId: "vp", followeeId: "dev" },
        ],
      });
      await orm.tickets.createMany({
        data: [
          { id: "t1", authorId: "dev", reviewerId: "lead" },
          { id: "t2", authorId: "lead", reviewerId: null },
        ],
      });

      recorder.statements.length = 0;

      return { orm, statements: recorder.statements };
    };

    const ids = (rows: Array<{ id: string }>) => {
      return rows.map((row) => row.id).sort();
    };

    test("self-referencing filters keep one alias per nesting level", async () => {
      const { orm, statements } = await open();

      const grandReports = await orm.staff.findMany({
        where: { reports: { some: { reports: { some: { name: "Dev" } } } } },
      });
      const underVp = await orm.staff.findMany({
        where: { manager: { is: { manager: { is: { id: "vp" } } } } },
      });
      const topDown = await orm.staff.findMany({
        where: {
          manager: { is: { manager: { isNot: null } } },
          reports: { none: {} },
        },
      });
      const mutual = await orm.staff.findMany({
        where: {
          following: { some: { following: { some: { id: "dev" } } } },
          followers: { some: { id: "dev" } },
        },
      });

      expect(statements).toHaveLength(4);
      expect(ids(grandReports)).toEqual(["vp"]);
      expect(ids(underVp)).toEqual(["dev"]);
      expect(ids(topDown)).toEqual(["dev"]);
      expect(ids(mutual)).toEqual(["lead"]);

      await orm.$raw.close();
    });

    test("self-referencing includes nest in one statement without alias clashes", async () => {
      const { orm, statements } = await open();

      const dev = await orm.staff.findUnique({
        where: { id: "dev" },
        include: {
          manager: { include: { manager: { include: { manager: true } } } },
          following: { include: { following: true } },
          reports: { include: { reports: true } },
        },
      });

      expect(statements).toHaveLength(1);
      expect(dev?.manager?.manager?.manager?.name).toBe("Ceo");
      expect(dev?.manager?.manager?.name).toBe("Vp");
      expect(dev?.following.map((row) => row.id)).toEqual(["lead"]);
      expect(dev?.following[0]?.following.map((row) => row.id)).toEqual(["vp"]);
      expect(dev?.reports).toEqual([]);
      expect(dev?.manager?.hiredAt).toEqual(
        new Date("2020-01-01T00:00:00.000Z"),
      );

      await orm.$raw.close();
    });

    test("two to-one relations to the same table load and filter independently", async () => {
      const { orm, statements } = await open();

      const rows = await orm.tickets.findMany({
        orderBy: { id: "asc" },
        include: { author: true, reviewer: true },
      });
      const reviewed = await orm.tickets.findMany({
        where: {
          author: { is: { name: "Dev" } },
          reviewer: { is: { name: "Lead" } },
        },
      });
      const unreviewed = await orm.tickets.findMany({
        where: { reviewer: { is: null }, author: { isNot: { name: "Dev" } } },
        include: { author: { include: { manager: true } } },
      });

      expect(statements).toHaveLength(3);
      expect(rows.map((row) => [row.author?.name, row.reviewer?.name])).toEqual(
        [
          ["Dev", "Lead"],
          ["Lead", undefined],
        ],
      );
      expect(ids(reviewed)).toEqual(["t1"]);
      expect(ids(unreviewed)).toEqual(["t2"]);
      expect(unreviewed[0]?.author?.manager?.name).toBe("Vp");

      await orm.$raw.close();
    });

    test("self-referencing many-to-many writes link both directions", async () => {
      const { orm } = await open();

      await orm.staff.update({
        where: { id: "ceo" },
        data: {
          following: { connect: [{ id: "vp" }, { id: "dev" }] },
          followers: { connect: [{ id: "lead" }] },
        },
      });

      const links = await orm.follows.findMany({
        where: { followerId: "ceo" },
      });
      const incoming = await orm.follows.findMany({
        where: { followeeId: "ceo" },
      });

      expect(links.map((link) => link.followeeId).sort()).toEqual([
        "dev",
        "vp",
      ]);
      expect(incoming.map((link) => link.followerId)).toEqual(["lead"]);

      await orm.staff.update({
        where: { id: "ceo" },
        data: {
          following: { set: [] },
          followers: { disconnect: [{ id: "lead" }] },
        },
      });

      expect(await orm.follows.count({ where: { followerId: "ceo" } })).toBe(0);
      expect(await orm.follows.count({ where: { followeeId: "ceo" } })).toBe(0);

      await orm.$raw.close();
    });
  });
}
