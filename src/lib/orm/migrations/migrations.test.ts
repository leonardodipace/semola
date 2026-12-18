import { describe, expect, test } from "bun:test";
import { check } from "../checks/index.js";
import {
  array,
  bigint,
  boolean,
  date,
  enumType,
  integer,
  json,
  jsonb,
  number,
  string,
  uuid,
} from "../column/index.js";
import { index, uniqueIndex } from "../indexes/index.js";
import { defineTable } from "../table/index.js";
import { getMigrationDialect } from "./dialect/index.js";
import { diffSchemas } from "./diff.js";
import { emptySchema, snapshotSchema } from "./snapshot.js";
import { assertSchemaSnapshot } from "./sql.js";
import type { SchemaSnapshot } from "./types.js";

describe("orm migrations snapshot/diff/sql", () => {
  test("diffs create table and renders sqlite sql", () => {
    const users = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
        email: string("email").notNull().unique(),
        status: enumType("status", ["draft", "live"]).notNull(),
      },
    });

    const to = snapshotSchema({ users });
    const ops = diffSchemas(emptySchema(), to, getMigrationDialect("sqlite"));
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops).toHaveLength(1);
    expect(ops[0]?.kind).toBe("createTable");
    expect(sql).toContain('CREATE TABLE "users"');
    expect(sql).toContain(
      '"id" TEXT CONSTRAINT "users_pkey" PRIMARY KEY NOT NULL',
    );
    expect(sql).toContain(
      '"email" TEXT NOT NULL CONSTRAINT "users_email_key" UNIQUE',
    );
    expect(sql).toContain(
      `"status" TEXT NOT NULL CONSTRAINT "users_status_check" CHECK ("status" IN ('draft', 'live'))`,
    );

    const down = getMigrationDialect("sqlite").render(
      diffSchemas(to, emptySchema(), getMigrationDialect("sqlite"), {
        strictAddColumn: false,
      }),
    );

    expect(down).toContain('DROP TABLE "users"');
  });

  test("renders postgres uuid and types", () => {
    const users = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
      },
    });

    const to = snapshotSchema({ users });
    const ops = diffSchemas(emptySchema(), to, getMigrationDialect("postgres"));
    const sql = getMigrationDialect("postgres").render(ops);

    expect(sql).toContain(
      '"id" UUID CONSTRAINT "users_pkey" PRIMARY KEY NOT NULL',
    );
  });

  test("sqlite adds nullable columns in place", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        bio: string("bio"),
      },
    });

    const ops = diffSchemas(
      snapshotSchema({ users: before }),
      snapshotSchema({ users: after }),
      getMigrationDialect("sqlite"),
    );
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops).toEqual([
      {
        kind: "addColumn",
        table: "users",
        column: expect.objectContaining({ name: "bio" }),
      },
    ]);
    expect(sql).toContain('ADD COLUMN "bio" TEXT');
  });

  test("refuses adding a not-null column without a default", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
      },
    });

    expect(() =>
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("sqlite"),
      ),
    ).toThrow("Cannot add NOT NULL column users.name without .dbDefault");
  });

  test("emits a table-level primary key for composite keys", () => {
    const members = defineTable({
      sqlName: "members",
      columns: {
        orgId: uuid("org_id").primaryKey().notNull(),
        userId: uuid("user_id").primaryKey().notNull(),
      },
    });
    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ members }),
        getMigrationDialect("sqlite"),
      ),
    );

    expect(sql).toContain(
      'CONSTRAINT "members_pkey" PRIMARY KEY ("org_id", "user_id")',
    );
    expect(sql).not.toContain(
      '"org_id" TEXT CONSTRAINT "members_pkey" PRIMARY KEY',
    );
  });

  test("sqlite maps integer primary keys to INTEGER and other numbers to REAL", () => {
    const items = defineTable({
      sqlName: "items",
      columns: {
        id: number("id").primaryKey().notNull(),
        price: number("price").notNull(),
      },
    });
    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ items }),
        getMigrationDialect("sqlite"),
      ),
    );

    expect(sql).toContain(
      '"id" INTEGER CONSTRAINT "items_pkey" PRIMARY KEY NOT NULL',
    );
    expect(sql).toContain('"price" REAL NOT NULL');
  });

  test("orders create table before add-column foreign keys", () => {
    const postsBefore = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const authors = defineTable({
      sqlName: "authors",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const postsAfter = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id").references(() => authors.columns.id),
      },
    });

    const ops = diffSchemas(
      snapshotSchema({ posts: postsBefore }),
      snapshotSchema({ authors, posts: postsAfter }),
      getMigrationDialect("postgres"),
    );
    const sql = getMigrationDialect("postgres").render(ops);
    const createAt = sql.indexOf('CREATE TABLE "authors"');
    const addAt = sql.indexOf("ADD COLUMN");

    expect(createAt).toBeGreaterThanOrEqual(0);
    expect(addAt).toBeGreaterThan(createAt);
    expect(sql.indexOf("ADD CONSTRAINT")).toBeGreaterThan(addAt);
    expect(sql).toContain(
      'ADD CONSTRAINT "posts_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "authors" ("id")',
    );
  });

  test("postgres drops foreign keys before dropping referenced tables", () => {
    const authors = defineTable({
      sqlName: "authors",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const postsBefore = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id").references(() => authors.columns.id),
      },
    });
    const postsAfter = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id"),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ authors, posts: postsBefore }),
        snapshotSchema({ posts: postsAfter }),
        getMigrationDialect("postgres"),
      ),
    );
    const dropFkAt = sql.indexOf("DROP CONSTRAINT");
    const dropAuthorsAt = sql.indexOf('DROP TABLE "authors"');

    expect(dropFkAt).toBeGreaterThanOrEqual(0);
    expect(dropAuthorsAt).toBeGreaterThan(dropFkAt);
  });

  test("postgres adds new-table foreign keys after parent column type changes", () => {
    const authorsBefore = defineTable({
      sqlName: "authors",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const authorsAfter = defineTable({
      sqlName: "authors",
      columns: {
        id: string("id").primaryKey().notNull(),
      },
    });
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: string("author_id").references(() => authorsAfter.columns.id),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ authors: authorsBefore }),
        snapshotSchema({ authors: authorsAfter, posts }),
        getMigrationDialect("postgres"),
      ),
    );
    const typeAt = sql.indexOf("TYPE TEXT");
    const addFkAt = sql.indexOf('ADD CONSTRAINT "posts_author_id_fkey"');
    const createPostsAt = sql.indexOf('CREATE TABLE "posts"');
    const createPostsEnd = sql.indexOf(";", createPostsAt);

    expect(typeAt).toBeGreaterThanOrEqual(0);
    expect(addFkAt).toBeGreaterThan(typeAt);
    expect(createPostsAt).toBeGreaterThanOrEqual(0);
    expect(sql.slice(createPostsAt, createPostsEnd)).not.toContain(
      "REFERENCES",
    );
  });

  test("postgres adds new-table foreign keys after unique-to-primary-key on the parent", () => {
    const usersBefore = defineTable({
      sqlName: "users",
      columns: {
        id: string("id").notNull().unique(),
      },
    });
    const usersAfter = defineTable({
      sqlName: "users",
      columns: {
        id: string("id").primaryKey().notNull(),
      },
    });
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: string("author_id").references(() => usersAfter.columns.id),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: usersBefore }),
        snapshotSchema({ users: usersAfter, posts }),
        getMigrationDialect("postgres"),
      ),
    );
    const addPkAt = sql.indexOf('ADD CONSTRAINT "users_pkey"');
    const addFkAt = sql.indexOf('ADD CONSTRAINT "posts_author_id_fkey"');

    expect(addPkAt).toBeGreaterThanOrEqual(0);
    expect(addFkAt).toBeGreaterThan(addPkAt);
  });

  test("sqlite recreates a child table before dropping its parent", () => {
    const authors = defineTable({
      sqlName: "authors",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const postsBefore = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id").references(() => authors.columns.id),
        title: string("title"),
      },
    });
    const postsAfter = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        title: string("title").notNull().dbDefault(""),
      },
    });
    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        snapshotSchema({ authors, posts: postsBefore }),
        snapshotSchema({ posts: postsAfter }),
        getMigrationDialect("sqlite"),
      ),
    );
    const recreateAt = sql.indexOf("posts__semola_tmp");
    const dropAuthorsAt = sql.indexOf('DROP TABLE "authors"');

    expect(recreateAt).toBeGreaterThanOrEqual(0);
    expect(dropAuthorsAt).toBeGreaterThan(recreateAt);
  });

  test("postgres add-column primary key adds the constraint after the column", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        email: string("email").notNull().unique(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id")
          .primaryKey()
          .notNull()
          .dbDefault("gen_random_uuid()", { as: "sql" }),
        email: string("email").notNull().unique(),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );
    const addColumnAt = sql.indexOf("ADD COLUMN");
    const addPkAt = sql.indexOf('ADD CONSTRAINT "users_pkey" PRIMARY KEY');

    expect(sql).not.toContain(
      'ADD COLUMN "id" UUID CONSTRAINT "users_pkey" PRIMARY KEY',
    );
    expect(addColumnAt).toBeGreaterThanOrEqual(0);
    expect(addPkAt).toBeGreaterThan(addColumnAt);
  });

  test("postgres drops primary key before dropping NOT NULL", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: string("id").primaryKey().notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: string("id"),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );
    const dropConstraintAt = sql.indexOf("DROP CONSTRAINT");
    const dropNotNullAt = sql.indexOf("DROP NOT NULL");

    expect(dropConstraintAt).toBeGreaterThanOrEqual(0);
    expect(dropNotNullAt).toBeGreaterThan(dropConstraintAt);
  });

  test("postgres unique to primary key drops the unique constraint", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: string("id").notNull().unique(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: string("id").primaryKey().notNull(),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );
    const dropUniqueAt = sql.indexOf("DROP CONSTRAINT");
    const addPkAt = sql.indexOf('ADD CONSTRAINT "users_pkey" PRIMARY KEY');

    expect(sql).toContain('DROP CONSTRAINT "users_id_key"');
    expect(sql).toContain('ADD CONSTRAINT "users_pkey" PRIMARY KEY');
    expect(addPkAt).toBeGreaterThan(dropUniqueAt);
  });

  test("sqlite recreates the table when adding a unique constraint", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email").notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email").notNull().unique(),
      },
    });
    const ops = diffSchemas(
      snapshotSchema({ users: before }),
      snapshotSchema({ users: after }),
      getMigrationDialect("sqlite"),
    );

    expect(ops[0]?.kind).toBe("recreateTable");
  });

  test("allows self-referential foreign keys", () => {
    let nodes = defineTable({
      sqlName: "nodes",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    nodes = defineTable({
      sqlName: "nodes",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        parentId: uuid("parent_id").references(() => nodes.columns.id),
      },
    });
    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ nodes }),
        getMigrationDialect("sqlite"),
      ),
    );

    expect(sql).toContain('REFERENCES "nodes" ("id")');
  });

  test("postgres creates circular foreign keys after both tables exist", () => {
    let b = defineTable({
      sqlName: "b",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const a = defineTable({
      sqlName: "a",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        bId: uuid("b_id").references(() => b.columns.id),
      },
    });
    b = defineTable({
      sqlName: "b",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        aId: uuid("a_id").references(() => a.columns.id),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ a, b }),
        getMigrationDialect("postgres"),
      ),
    );
    const createAAt = sql.indexOf('CREATE TABLE "a"');
    const createBAt = sql.indexOf('CREATE TABLE "b"');
    const addAFkAt = sql.indexOf('ADD CONSTRAINT "a_b_id_fkey"');
    const addBFkAt = sql.indexOf('ADD CONSTRAINT "b_a_id_fkey"');

    expect(sql).not.toContain("Circular foreign key");
    expect(createAAt).toBeGreaterThanOrEqual(0);
    expect(createBAt).toBeGreaterThanOrEqual(0);
    expect(addAFkAt).toBeGreaterThan(createAAt);
    expect(addAFkAt).toBeGreaterThan(createBAt);
    expect(addBFkAt).toBeGreaterThan(createAAt);
    expect(addBFkAt).toBeGreaterThan(createBAt);
    expect(sql.slice(0, Math.min(addAFkAt, addBFkAt))).not.toContain(
      "REFERENCES",
    );
  });

  test("sqlite rejects circular foreign keys between new tables", () => {
    let b = defineTable({
      sqlName: "b",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const a = defineTable({
      sqlName: "a",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        bId: uuid("b_id").references(() => b.columns.id),
      },
    });
    b = defineTable({
      sqlName: "b",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        aId: uuid("a_id").references(() => a.columns.id),
      },
    });

    expect(() =>
      getMigrationDialect("sqlite").render(
        diffSchemas(
          emptySchema(),
          snapshotSchema({ a, b }),
          getMigrationDialect("sqlite"),
        ),
      ),
    ).toThrow("Circular foreign keys between new tables are not supported");
  });

  test("postgres drops inbound foreign keys before altering a referenced column type", () => {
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
        authorId: uuid("author_id").references(() => authors.columns.id),
      },
    });
    const authorsAfter = defineTable({
      sqlName: "authors",
      columns: {
        id: string("id").primaryKey().notNull(),
      },
    });
    const postsAfter = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: string("author_id").references(() => authorsAfter.columns.id),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ authors, posts }),
        snapshotSchema({ authors: authorsAfter, posts: postsAfter }),
        getMigrationDialect("postgres"),
      ),
    );
    const dropFkAt = sql.indexOf('DROP CONSTRAINT "posts_author_id_fkey"');
    const alterTypeAt = sql.indexOf("TYPE TEXT");
    const addFkAt = sql.indexOf('ADD CONSTRAINT "posts_author_id_fkey"');

    expect(dropFkAt).toBeGreaterThanOrEqual(0);
    expect(alterTypeAt).toBeGreaterThan(dropFkAt);
    expect(addFkAt).toBeGreaterThan(alterTypeAt);
  });

  test("postgres rebuilds a composite primary key as a table constraint", () => {
    const before = defineTable({
      sqlName: "members",
      columns: {
        orgId: uuid("org_id").primaryKey().notNull(),
        userId: uuid("user_id").notNull(),
      },
    });
    const after = defineTable({
      sqlName: "members",
      columns: {
        orgId: uuid("org_id").primaryKey().notNull(),
        userId: uuid("user_id").primaryKey().notNull(),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ members: before }),
        snapshotSchema({ members: after }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).toContain('DROP CONSTRAINT "members_pkey"');
    expect(sql).toContain(
      'ADD CONSTRAINT "members_pkey" PRIMARY KEY ("org_id", "user_id")',
    );
    expect(sql).not.toContain('PRIMARY KEY ("user_id")');

    const dropConstraintAt = sql.indexOf("DROP CONSTRAINT");
    const addConstraintAt = sql.indexOf("ADD CONSTRAINT");

    expect(addConstraintAt).toBeGreaterThan(dropConstraintAt);
  });

  test("postgres drops primary key before dropping a composite key column", () => {
    const before = defineTable({
      sqlName: "members",
      columns: {
        orgId: uuid("org_id").primaryKey().notNull(),
        userId: uuid("user_id").primaryKey().notNull(),
      },
    });
    const after = defineTable({
      sqlName: "members",
      columns: {
        orgId: uuid("org_id").primaryKey().notNull(),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ members: before }),
        snapshotSchema({ members: after }),
        getMigrationDialect("postgres"),
      ),
    );
    const dropPkAt = sql.indexOf('DROP CONSTRAINT "members_pkey"');
    const dropColumnAt = sql.indexOf('DROP COLUMN "user_id"');
    const addPkAt = sql.indexOf(
      'ADD CONSTRAINT "members_pkey" PRIMARY KEY ("org_id")',
    );

    expect(dropPkAt).toBeGreaterThanOrEqual(0);
    expect(dropColumnAt).toBeGreaterThan(dropPkAt);
    expect(addPkAt).toBeGreaterThan(dropColumnAt);
  });

  test("warns when a table is dropped and another is created", () => {
    const users = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const people = defineTable({
      sqlName: "people",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        snapshotSchema({ users }),
        snapshotSchema({ people }),
        getMigrationDialect("sqlite"),
      ),
    );

    expect(sql).toContain(
      "-- warning: drops table(s) users and creates people; data in dropped tables will be lost",
    );
  });

  test("warns when a table is dropped without a matching create", () => {
    const users = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        snapshotSchema({ users }),
        emptySchema(),
        getMigrationDialect("sqlite"),
        {
          strictAddColumn: false,
        },
      ),
    );

    expect(sql).toContain(
      "-- warning: drops table(s) users; data in those tables will be lost",
    );
  });

  test("warns when adding a unique column with a constant default", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email").notNull().unique().dbDefault("x"),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).toContain(
      "unique/primary key with a constant default fails if the table has more than one row",
    );
  });

  test("warns when adding a unique column with a scientific-notation default", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        score: number("score")
          .notNull()
          .unique()
          .dbDefault("1e3", { as: "sql" }),
      },
    });
    const ops = diffSchemas(
      snapshotSchema({ users: before }),
      snapshotSchema({ users: after }),
      getMigrationDialect("sqlite"),
    );
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops[0]?.kind).toBe("recreateTable");
    expect(sql).toContain(
      "unique/primary key with a constant default fails if the table has more than one row",
    );
  });

  test("warns when postgres sets NOT NULL on an existing column", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email"),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email").notNull(),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).toContain('ALTER COLUMN "email" SET NOT NULL');
    expect(sql).toContain(
      'ALTER COLUMN "users"."email" SET NOT NULL fails if existing rows contain NULL',
    );
  });

  test("warns when sqlite recreates a table to tighten nullability", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email"),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email").notNull().dbDefault(""),
      },
    });
    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("sqlite"),
      ),
    );

    expect(sql).toContain("CREATE TABLE");
    expect(sql).toContain(
      'recreate "users"."email" as NOT NULL fails if existing rows contain NULL',
    );
  });

  test("warns when down SQL re-adds a NOT NULL column without a default", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const down = getMigrationDialect("sqlite").render(
      diffSchemas(
        snapshotSchema({ users: after }),
        snapshotSchema({ users: before }),
        getMigrationDialect("sqlite"),
        { strictAddColumn: false },
      ),
    );

    expect(down).toContain(
      'ADD COLUMN "users"."name" NOT NULL without default fails if the table has rows',
    );
  });

  test("updates postgres enum check constraints", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        status: enumType("status", ["draft", "live"]).notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        status: enumType("status", ["draft", "live", "archived"]).notNull(),
      },
    });

    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).toContain('DROP CONSTRAINT "users_status_check"');
    expect(sql).toContain('ADD CONSTRAINT "users_status_check"');
    expect(sql).toContain("'archived'");
    expect(sql).not.toContain("ALTER COLUMN");
    expect(sql).not.toContain(
      "enum CHECK fails if existing rows have values outside",
    );
  });

  test("sqlite recreate casts columns when types change", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        age: string("age").notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        age: number("age").notNull(),
      },
    });

    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("sqlite"),
      ),
    );

    expect(sql).toContain(
      'INSERT INTO "users__semola_tmp" ("id", "age") SELECT "id", CAST("age" AS REAL) FROM "users"',
    );
    expect(sql).toContain('CONSTRAINT "users_pkey"');
    expect(sql).not.toContain("users__semola_tmp_pkey");
  });

  test("postgres type changes drop defaults, cast with USING, then set the new default", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        age: string("age").notNull().dbDefault("0"),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        age: number("age").notNull().dbDefault(1),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );

    const dropDefaultAt = sql.indexOf("DROP DEFAULT");
    const typeAt = sql.indexOf("TYPE ");
    const setDefaultAt = sql.indexOf("SET DEFAULT");

    expect(sql).toContain(
      'ALTER COLUMN "age" TYPE DOUBLE PRECISION USING CAST("age" AS DOUBLE PRECISION)',
    );
    expect(dropDefaultAt).toBeGreaterThanOrEqual(0);
    expect(typeAt).toBeGreaterThan(dropDefaultAt);
    expect(setDefaultAt).toBeGreaterThan(typeAt);
  });

  test("postgres drops enum checks before TYPE", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        status: enumType("status", ["draft", "live"]).notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        status: number("status").notNull(),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );
    const dropCheckAt = sql.indexOf('DROP CONSTRAINT "users_status_check"');
    const typeAt = sql.indexOf("TYPE ");

    expect(dropCheckAt).toBeGreaterThanOrEqual(0);
    expect(typeAt).toBeGreaterThan(dropCheckAt);
  });

  test("assertSchemaSnapshot rejects non-object payloads", () => {
    expect(() => assertSchemaSnapshot([], "schema.json")).toThrow(
      "Invalid schema.json",
    );
    expect(() => assertSchemaSnapshot(null, "schema.json")).toThrow(
      "Invalid schema.json",
    );
    expect(() => assertSchemaSnapshot(1, "schema.json")).toThrow(
      "Invalid schema.json",
    );
    expect(() => assertSchemaSnapshot({}, "schema.json")).toThrow(
      "Invalid schema.json",
    );
    expect(() => assertSchemaSnapshot({ tables: null }, "schema.json")).toThrow(
      "Invalid schema.json",
    );
    expect(() =>
      assertSchemaSnapshot({ tables: { users: 1 } }, "schema.json"),
    ).toThrow("Invalid schema.json");
    expect(() =>
      assertSchemaSnapshot(
        { tables: { users: { name: "users", columns: { id: 1 } } } },
        "schema.json",
      ),
    ).toThrow("Invalid schema.json");
    expect(() =>
      assertSchemaSnapshot(
        {
          tables: {
            users: {
              name: "people",
              columns: {},
            },
          },
        },
        "schema.json",
      ),
    ).toThrow("does not match name");
  });

  test("assertSchemaSnapshot accepts a schema object", () => {
    const schema = {
      tables: {
        users: {
          name: "users",
          columns: {
            id: {
              name: "id",
              type: "string",
              isNullable: false,
              isPrimaryKey: true,
              isUnique: false,
              sqlType: "uuid",
            },
          },
          indexes: {},
          checks: {},
        },
      },
    } satisfies SchemaSnapshot;

    expect(assertSchemaSnapshot({ tables: {} }, "schema.json")).toEqual({
      tables: {},
    });
    expect(assertSchemaSnapshot(schema, "schema.json")).toEqual(schema);

    const wrapped = {
      tables: {
        users: {
          ...schema.tables.users,
          columns: {
            id: { ...schema.tables.users.columns.id, sqlType: ["uuid"] },
          },
        },
      },
    };

    expect(() => assertSchemaSnapshot(wrapped, "schema.json")).toThrow(
      "id has unknown sqlType",
    );
  });

  test("assertSchemaSnapshot rejects dangling foreign-key targets", () => {
    expect(() =>
      assertSchemaSnapshot(
        {
          tables: {
            posts: {
              name: "posts",
              columns: {
                authorId: {
                  name: "authorId",
                  type: "string",
                  isNullable: true,
                  isPrimaryKey: false,
                  isUnique: false,
                  references: { table: "users", column: "id" },
                },
              },
              indexes: {},
              checks: {},
            },
          },
        },
        "schema.json",
      ),
    ).toThrow("references missing table users");
  });

  test("throws when a foreign key target is not in the schema", () => {
    const users = defineTable({
      sqlName: "users",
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
          .references(() => users.columns.id),
      },
    });

    expect(() => snapshotSchema({ posts })).toThrow(
      "not in createOrm({ tables })",
    );
  });

  test("throws when a foreign key type does not match its target", () => {
    const users = defineTable({
      sqlName: "users",
      columns: {
        id: string("id").primaryKey().notNull(),
      },
    });
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id")
          .notNull()
          .references(() => users.columns.id),
      },
    });

    expect(() => snapshotSchema({ users, posts })).toThrow(
      "posts.author_id type uuid does not match referenced users.id type string",
    );
  });

  test("quotes JS dbDefault values and passes as: sql through", () => {
    const quoted = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        role: string("role").notNull().dbDefault("'anon'", { as: "sql" }),
      },
    });
    const bare = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        role: string("role").notNull().dbDefault("anon"),
      },
    });
    const apostrophe = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        role: string("role").notNull().dbDefault("it's"),
      },
    });
    const generated = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull().dbDefault("gen_random_uuid()", {
          as: "sql",
        }),
      },
    });

    expect(
      snapshotSchema({ users: quoted }).tables.users?.columns.role?.dbDefault,
    ).toBe("'anon'");
    expect(
      snapshotSchema({ users: bare }).tables.users?.columns.role?.dbDefault,
    ).toBe("'anon'");
    expect(
      snapshotSchema({ users: apostrophe }).tables.users?.columns.role
        ?.dbDefault,
    ).toBe("'it''s'");
    expect(
      snapshotSchema({ users: generated }).tables.users?.columns.id?.dbDefault,
    ).toBe("gen_random_uuid()");

    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ users: generated }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).toContain("DEFAULT gen_random_uuid()");
  });

  test("warns when a table drops and adds columns", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        bio: string("bio"),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        about: string("about"),
      },
    });

    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("sqlite"),
      ),
    );

    expect(sql).toContain('-- warning: "users" drops bio and adds about');
  });

  test("renders json, jsonb, boolean, and date types", () => {
    const events = defineTable({
      sqlName: "events",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        ok: boolean("ok").notNull(),
        at: date("at").notNull(),
        meta: json("meta"),
        extra: jsonb("extra"),
      },
    });
    const sqlite = getMigrationDialect("sqlite").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ events }),
        getMigrationDialect("sqlite"),
      ),
    );
    const postgres = getMigrationDialect("postgres").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ events }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sqlite).toContain('"ok" INTEGER NOT NULL');
    expect(sqlite).toContain('"at" TEXT NOT NULL');
    expect(sqlite).toContain('"meta" TEXT');
    expect(sqlite).toContain('"extra" TEXT');
    expect(postgres).toContain('"ok" BOOLEAN NOT NULL');
    expect(postgres).toContain('"at" TIMESTAMP NOT NULL');
    expect(postgres).toContain('"meta" JSON,');
    expect(postgres).toContain('"extra" JSONB');
  });

  test("sqlite adds a column with a default in place", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        role: string("role").notNull().dbDefault("member"),
      },
    });
    const ops = diffSchemas(
      snapshotSchema({ users: before }),
      snapshotSchema({ users: after }),
      getMigrationDialect("sqlite"),
    );
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops[0]?.kind).toBe("addColumn");
    expect(sql).toContain("ADD COLUMN \"role\" TEXT NOT NULL DEFAULT 'member'");
    expect(sql).not.toContain("users__semola_tmp");
  });

  test("sqlite recreates the table when adding a column with a non-constant default", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        createdAt: string("created_at")
          .notNull()
          .dbDefault("CURRENT_TIMESTAMP", { as: "sql" }),
      },
    });
    const ops = diffSchemas(
      snapshotSchema({ users: before }),
      snapshotSchema({ users: after }),
      getMigrationDialect("sqlite"),
    );
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops[0]?.kind).toBe("recreateTable");
    expect(sql).toContain("CURRENT_TIMESTAMP");
    expect(sql).toContain("users__semola_tmp");
    expect(sql).not.toContain("ADD COLUMN");
  });

  test("sqlite recreates table for reference-only foreign key changes", () => {
    const authors = defineTable({
      sqlName: "authors",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const postsBefore = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id"),
      },
    });
    const postsAfter = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id").references(() => authors.columns.id),
      },
    });
    const ops = diffSchemas(
      snapshotSchema({ authors, posts: postsBefore }),
      snapshotSchema({ authors, posts: postsAfter }),
      getMigrationDialect("sqlite"),
    );
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops.some((op) => op.kind === "recreateTable")).toBe(true);
    expect(sql).toContain("posts__semola_tmp");
    expect(sql).toContain('REFERENCES "authors" ("id")');
  });

  test("postgres drops and sets defaults without a type change", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        role: string("role").notNull().dbDefault("a"),
      },
    });
    const dropped = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        role: string("role").notNull(),
      },
    });
    const replaced = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        role: string("role").notNull().dbDefault("b"),
      },
    });

    expect(
      getMigrationDialect("postgres").render(
        diffSchemas(
          snapshotSchema({ users: before }),
          snapshotSchema({ users: dropped }),
          getMigrationDialect("postgres"),
        ),
      ),
    ).toContain('ALTER COLUMN "role" DROP DEFAULT');
    expect(
      getMigrationDialect("postgres").render(
        diffSchemas(
          snapshotSchema({ users: dropped }),
          snapshotSchema({ users: replaced }),
          getMigrationDialect("postgres"),
        ),
      ),
    ).toContain("SET DEFAULT 'b'");
  });

  test("throws when adding a foreign key without a target", () => {
    expect(() =>
      getMigrationDialect("postgres").render([
        {
          kind: "addForeignKey",
          table: "posts",
          column: {
            name: "author_id",
            type: "string",
            isNullable: true,
            isPrimaryKey: false,
            isUnique: false,
          },
        },
      ]),
    ).toThrow("without a target");
  });

  test("sqlite copies the remaining columns when it recreates a table to drop a unique column", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        bio: string("bio"),
        email: string("email").notNull().unique(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        bio: string("bio"),
      },
    });
    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("sqlite"),
      ),
    );

    expect(sql).toContain(
      'INSERT INTO "users__semola_tmp" ("id", "bio") SELECT "id", "bio" FROM "users"',
    );
  });

  test("narrowing an enum updates the check constraint", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        status: enumType("status", ["draft", "live", "archived"]).notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        status: enumType("status", ["draft", "live"]).notNull(),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).toContain('DROP CONSTRAINT "users_status_check"');
    expect(sql).toContain('ADD CONSTRAINT "users_status_check"');
    expect(sql).toContain("'draft'");
    expect(sql).toContain("'live'");
    expect(sql).not.toContain("'archived'");
    expect(sql).toContain(
      'ALTER COLUMN "users"."status" enum CHECK fails if existing rows have values outside draft, live',
    );
  });

  test("sqlite drops a nullable column in place", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        bio: string("bio"),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const ops = diffSchemas(
      snapshotSchema({ users: before }),
      snapshotSchema({ users: after }),
      getMigrationDialect("sqlite"),
    );
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops).toEqual([
      {
        kind: "dropColumn",
        table: "users",
        column: expect.objectContaining({ name: "bio" }),
      },
    ]);
    expect(sql).toContain('DROP COLUMN "bio"');
    expect(sql).not.toContain("users__semola_tmp");
  });

  test("postgres SET NOT NULL comes before adding a unique constraint", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email"),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email").notNull().unique(),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );
    const notNullAt = sql.indexOf("SET NOT NULL");
    const uniqueAt = sql.indexOf('ADD CONSTRAINT "users_email_key" UNIQUE');

    expect(notNullAt).toBeGreaterThanOrEqual(0);
    expect(uniqueAt).toBeGreaterThan(notNullAt);
  });

  test("postgres DROP NOT NULL follows dropping a unique constraint", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email").notNull().unique(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email"),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );
    const dropUniqueAt = sql.indexOf('DROP CONSTRAINT "users_email_key"');
    const dropNotNullAt = sql.indexOf("DROP NOT NULL");

    expect(dropUniqueAt).toBeGreaterThanOrEqual(0);
    expect(dropNotNullAt).toBeGreaterThan(dropUniqueAt);
  });

  test("json scalar dbDefaults emit valid JSON for both adapters", () => {
    const events = defineTable({
      sqlName: "events",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        label: json("label").notNull().dbDefault("anon"),
        extra: jsonb("extra").notNull().dbDefault("anon"),
      },
    });
    const sqlite = getMigrationDialect("sqlite").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ events }),
        getMigrationDialect("sqlite"),
      ),
    );
    const postgres = getMigrationDialect("postgres").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ events }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sqlite).toContain(`"label" TEXT NOT NULL DEFAULT '"anon"'`);
    expect(sqlite).toContain(`"extra" TEXT NOT NULL DEFAULT '"anon"'`);
    expect(postgres).toContain(`"label" JSON NOT NULL DEFAULT '"anon"'`);
    expect(postgres).toContain(`"extra" JSONB NOT NULL DEFAULT '"anon"'`);

    const { columns } = snapshotSchema({ events }).tables.events ?? {};

    expect(columns?.label?.dbDefault).toBe(`'"anon"'`);
    expect(columns?.extra?.dbDefault).toBe(`'"anon"'`);
  });

  test("boolean and number dbDefaults render correctly", () => {
    const flags = defineTable({
      sqlName: "flags",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        on: boolean("on").notNull().dbDefault(true),
        score: number("score").notNull().dbDefault(0),
      },
    });
    const sqlite = getMigrationDialect("sqlite").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ flags }),
        getMigrationDialect("sqlite"),
      ),
    );
    const postgres = getMigrationDialect("postgres").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ flags }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sqlite).toContain('"on" INTEGER NOT NULL DEFAULT 1');
    expect(sqlite).toContain('"score" REAL NOT NULL DEFAULT 0');
    expect(postgres).toContain('"on" BOOLEAN NOT NULL DEFAULT true');
    expect(postgres).toContain('"score" DOUBLE PRECISION NOT NULL DEFAULT 0');
  });

  test("changing only a foreign key target emits drop and add foreign key on postgres", () => {
    const authors = defineTable({
      sqlName: "authors",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const people = defineTable({
      sqlName: "people",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const postsBefore = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id").references(() => authors.columns.id),
      },
    });
    const postsAfter = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id").references(() => people.columns.id),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ authors, people, posts: postsBefore }),
        snapshotSchema({ authors, people, posts: postsAfter }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).toContain('DROP CONSTRAINT "posts_author_id_fkey"');
    expect(sql).toContain('ADD CONSTRAINT "posts_author_id_fkey"');
    expect(sql).toContain('REFERENCES "people" ("id")');
    expect(sql).not.toContain("ALTER COLUMN");
  });

  test("warns when sqlite recreates a table to narrow an enum", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        status: enumType("status", ["draft", "live", "archived"]).notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        status: enumType("status", ["draft", "live"]).notNull(),
      },
    });
    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("sqlite"),
      ),
    );

    expect(sql).toContain("CREATE TABLE");
    expect(sql).toContain(
      'recreate "users"."status" enum CHECK fails if existing rows have values outside draft, live',
    );
  });

  test("sqlite recreate copies shared columns when dropping a foreign key", () => {
    const authors = defineTable({
      sqlName: "authors",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const postsBefore = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id").references(() => authors.columns.id),
        title: string("title"),
      },
    });
    const postsAfter = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        authorId: uuid("author_id"),
        title: string("title"),
      },
    });
    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        snapshotSchema({ authors, posts: postsBefore }),
        snapshotSchema({ authors, posts: postsAfter }),
        getMigrationDialect("sqlite"),
      ),
    );

    expect(sql).toContain("posts__semola_tmp");
    expect(sql).toContain(
      'INSERT INTO "posts__semola_tmp" ("id", "author_id", "title") SELECT "id", "author_id", "title" FROM "posts"',
    );
    expect(sql).not.toContain('REFERENCES "authors"');
  });

  test("sqlite ordered create keeps parent tables before children with FKs", () => {
    const users = defineTable({
      sqlName: "users",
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
          .references(() => users.columns.id),
      },
    });
    const sql = getMigrationDialect("sqlite").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ posts, users }),
        getMigrationDialect("sqlite"),
      ),
    );
    const usersAt = sql.indexOf('CREATE TABLE "users"');
    const postsAt = sql.indexOf('CREATE TABLE "posts"');

    expect(usersAt).toBeGreaterThanOrEqual(0);
    expect(postsAt).toBeGreaterThan(usersAt);
  });

  test("sqlite drops and recreates when removing a primary key column", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email").notNull().unique(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        email: string("email").primaryKey().notNull(),
      },
    });
    const ops = diffSchemas(
      snapshotSchema({ users: before }),
      snapshotSchema({ users: after }),
      getMigrationDialect("sqlite"),
    );
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops.some((op) => op.kind === "recreateTable")).toBe(true);
    expect(sql).toContain("users__semola_tmp");
    expect(sql).toContain(
      'INSERT INTO "users__semola_tmp" ("email") SELECT "email" FROM "users"',
    );
    expect(sql).toContain("PRIMARY KEY");
    expect(sql).not.toContain('"id"');
  });

  test("boolean false dbDefault renders for both adapters", () => {
    const flags = defineTable({
      sqlName: "flags",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        on: boolean("on").notNull().dbDefault(false),
      },
    });
    const sqlite = getMigrationDialect("sqlite").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ flags }),
        getMigrationDialect("sqlite"),
      ),
    );
    const postgres = getMigrationDialect("postgres").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ flags }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sqlite).toContain("DEFAULT 0");
    expect(postgres).toContain("DEFAULT false");
  });

  test("warns when a string column becomes an enum", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        status: string("status").notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        status: enumType("status", ["draft", "live"]).notNull(),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).toContain(
      'ALTER COLUMN "users"."status" enum CHECK fails if existing rows have values outside draft, live',
    );
  });

  test("warns for a constant-default primary key but not a SQL expression default", () => {
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        token: string("token")
          .notNull()
          .unique()
          .dbDefault("gen_random_uuid()", { as: "sql" }),
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ users: before }),
        snapshotSchema({ users: after }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).not.toContain(
      "unique/primary key with a constant default fails if the table has more than one row",
    );

    const tagsBefore = defineTable({
      sqlName: "tags",
      columns: {
        name: string("name").notNull(),
      },
    });
    const tagsAfter = defineTable({
      sqlName: "tags",
      columns: {
        name: string("name").notNull(),
        id: string("id").primaryKey().notNull().dbDefault("x"),
      },
    });
    const primaryKeySql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ tags: tagsBefore }),
        snapshotSchema({ tags: tagsAfter }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(primaryKeySql).toContain(
      '-- warning: ADD COLUMN "tags"."id" unique/primary key with a constant default fails if the table has more than one row',
    );
  });
});

describe("orm migrations indexes", () => {
  const postsColumns = {
    id: uuid("id").primaryKey().notNull(),
    authorId: uuid("author_id").notNull(),
    slug: string("slug").notNull(),
    createdAt: date("created_at").notNull(),
    deletedAt: date("deleted_at").nullable(),
  };

  test("snapshots indexes on tables", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [
        index("posts_author_created_idx").on(
          columns.authorId,
          columns.createdAt,
        ),
        uniqueIndex("posts_slug_idx").on(columns.slug),
      ],
    });
    const snapshot = snapshotSchema({ posts });
    const indexes = snapshot.tables.posts?.indexes;

    expect(Object.keys(indexes ?? {})).toEqual([
      "posts_author_created_idx",
      "posts_slug_idx",
    ]);
    expect(indexes?.posts_author_created_idx).toEqual({
      name: "posts_author_created_idx",
      table: "posts",
      columns: ["author_id", "created_at"],
      unique: false,
    });
    expect(indexes?.posts_slug_idx).toEqual({
      name: "posts_slug_idx",
      table: "posts",
      columns: ["slug"],
      unique: true,
    });
  });

  test("postgres renders partial index WHERE clause", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [
        index("posts_active_author_idx")
          .on(columns.authorId)
          .where("deleted_at IS NULL"),
      ],
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ posts }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).toContain(
      'CREATE INDEX "posts_active_author_idx"\n  ON "posts" ("author_id")\n  WHERE deleted_at IS NULL',
    );
  });

  test("removes index from existing table", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [index("posts_author_idx").on(columns.authorId)],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("postgres"),
    );
    const sql = getMigrationDialect("postgres").render(ops);

    expect(ops).toEqual([{ kind: "dropIndex", index: expect.any(Object) }]);
    expect(sql).toContain('DROP INDEX "posts_author_idx"');
  });

  test("changes index columns via drop and create", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [index("posts_lookup_idx").on(columns.authorId)],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [
        index("posts_lookup_idx").on(columns.authorId, columns.createdAt),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("postgres"),
    );
    const sql = getMigrationDialect("postgres").render(ops);

    expect(ops.map((op) => op.kind)).toEqual(["dropIndex", "createIndex"]);
    expect(sql).toContain('DROP INDEX "posts_lookup_idx"');
    expect(sql).toContain(
      'CREATE INDEX "posts_lookup_idx"\n  ON "posts" ("author_id", "created_at")',
    );
  });

  test("toggles index unique flag via drop and create", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [index("posts_slug_idx").on(columns.slug)],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [uniqueIndex("posts_slug_idx").on(columns.slug)],
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ posts: before }),
        snapshotSchema({ posts: after }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).toContain('DROP INDEX "posts_slug_idx"');
    expect(sql).toContain('CREATE UNIQUE INDEX "posts_slug_idx"');
  });

  test("changes index where clause via drop and create on postgres", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [
        index("posts_active_idx")
          .on(columns.authorId)
          .where("deleted_at IS NULL"),
      ],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [
        index("posts_active_idx")
          .on(columns.authorId)
          .where("deleted_at IS NULL AND status = 'live'"),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("postgres"),
    );
    const sql = getMigrationDialect("postgres").render(ops);

    expect(ops.map((op) => op.kind)).toEqual(["dropIndex", "createIndex"]);
    expect(sql).toContain("WHERE deleted_at IS NULL AND status = 'live'");
  });

  test("dropped table emits dropIndex before dropTable", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [
        index("posts_author_idx").on(columns.authorId),
        uniqueIndex("posts_slug_idx").on(columns.slug),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts }),
      emptySchema(),
      getMigrationDialect("postgres"),
      { strictAddColumn: false },
    );
    const sql = getMigrationDialect("postgres").render(ops);

    expect(ops.map((op) => op.kind)).toEqual([
      "dropIndex",
      "dropIndex",
      "dropTable",
    ]);
    expect(sql).toContain('DROP INDEX "posts_author_idx"');
    expect(sql).toContain('DROP INDEX "posts_slug_idx"');
    expect(sql.indexOf('DROP INDEX "posts_author_idx"')).toBeLessThan(
      sql.indexOf('DROP TABLE "posts"'),
    );
    expect(sql.indexOf('DROP INDEX "posts_slug_idx"')).toBeLessThan(
      sql.indexOf('DROP TABLE "posts"'),
    );
  });

  test("sqlite adds multiple indexes to existing table in place", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [
        index("posts_author_idx").on(columns.authorId),
        uniqueIndex("posts_slug_idx").on(columns.slug),
        index("posts_active_idx")
          .on(columns.authorId)
          .where("deleted_at IS NULL"),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("sqlite"),
    );
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops.map((op) => op.kind)).toEqual([
      "createIndex",
      "createIndex",
      "createIndex",
    ]);
    expect(sql).toContain('CREATE INDEX "posts_author_idx"');
    expect(sql).toContain('CREATE UNIQUE INDEX "posts_slug_idx"');
    expect(sql).toContain('CREATE INDEX "posts_active_idx"');
    expect(sql).toContain("WHERE deleted_at IS NULL");
  });

  test("down migration drops index before dropping table on sqlite", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [index("posts_author_idx").on(columns.authorId)],
    });
    const to = snapshotSchema({ posts });
    const down = getMigrationDialect("sqlite").render(
      diffSchemas(to, emptySchema(), getMigrationDialect("sqlite"), {
        strictAddColumn: false,
      }),
    );
    const dropIndexAt = down.indexOf('DROP INDEX "posts_author_idx"');
    const dropTableAt = down.indexOf('DROP TABLE "posts"');

    expect(dropIndexAt).toBeGreaterThanOrEqual(0);
    expect(dropTableAt).toBeGreaterThan(dropIndexAt);
  });

  test("identical schemas with indexes produce no ops", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [index("posts_author_idx").on(columns.authorId)],
    });
    const snapshot = snapshotSchema({ posts });

    expect(
      diffSchemas(snapshot, snapshot, getMigrationDialect("postgres")),
    ).toEqual([]);
    expect(
      diffSchemas(snapshot, snapshot, getMigrationDialect("sqlite")),
    ).toEqual([]);
  });

  test("assertSchemaSnapshot accepts indexes and checks on tables", () => {
    const authorId = "author_id";
    const indexName = "posts_author_idx";
    const checkName = "posts_age_check";
    const schema = {
      tables: {
        posts: {
          name: "posts",
          columns: {
            [authorId]: {
              name: authorId,
              type: "string",
              isNullable: false,
              isPrimaryKey: false,
              isUnique: false,
              sqlType: "uuid",
            },
            age: {
              name: "age",
              type: "number",
              isNullable: true,
              isPrimaryKey: false,
              isUnique: false,
            },
          },
          indexes: {
            [indexName]: {
              name: indexName,
              table: "posts",
              columns: [authorId],
              unique: false,
            },
          },
          checks: {
            [checkName]: {
              name: checkName,
              table: "posts",
              expression: "age > 21",
              columns: ["age"],
            },
          },
        },
      },
    } satisfies SchemaSnapshot;

    expect(assertSchemaSnapshot(schema, "schema.json")).toEqual(schema);
  });

  test("assertSchemaSnapshot defaults missing indexes and checks to empty objects", () => {
    const authorId = "author_id";
    const normalized = assertSchemaSnapshot(
      {
        tables: {
          posts: {
            name: "posts",
            columns: {
              [authorId]: {
                name: authorId,
                type: "string",
                isNullable: false,
                isPrimaryKey: false,
                isUnique: false,
              },
            },
          },
        },
      },
      "schema.json",
    );

    expect(normalized.tables.posts?.indexes).toEqual({});
    expect(normalized.tables.posts?.checks).toEqual({});
  });

  test("assertSchemaSnapshot rejects invalid index snapshot", () => {
    expect(() =>
      assertSchemaSnapshot(
        {
          tables: {
            posts: {
              name: "posts",
              columns: {},
              indexes: {
                bad: 1,
              },
            },
          },
        },
        "schema.json",
      ),
    ).toThrow("Invalid schema.json");
  });

  test("createIndex SQL follows createTable SQL on new table", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [index("posts_author_idx").on(columns.authorId)],
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        emptySchema(),
        snapshotSchema({ posts }),
        getMigrationDialect("postgres"),
      ),
    );
    const createTableAt = sql.indexOf('CREATE TABLE "posts"');
    const createIndexAt = sql.indexOf('CREATE INDEX "posts_author_idx"');

    expect(createTableAt).toBeGreaterThanOrEqual(0);
    expect(createIndexAt).toBeGreaterThan(createTableAt);
  });

  test("sqlite applies changed partial index where clause in place", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [
        index("posts_active_idx")
          .on(columns.authorId)
          .where("deleted_at IS NULL"),
      ],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [
        index("posts_active_idx")
          .on(columns.authorId)
          .where("deleted_at IS NULL AND status = 'live'"),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("sqlite"),
    );
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops.map((op) => op.kind)).toEqual(["dropIndex", "createIndex"]);
    expect(sql).toContain("WHERE deleted_at IS NULL AND status = 'live'");
  });

  test("sqlite drops index before column when dropping indexed column", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [index("posts_author_idx").on(columns.authorId)],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: {
        id: postsColumns.id,
        slug: postsColumns.slug,
        createdAt: postsColumns.createdAt,
        deletedAt: postsColumns.deletedAt,
      },
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("sqlite"),
    );

    expect(ops.map((op) => op.kind)).toEqual(["dropIndex", "dropColumn"]);
  });
});

describe("orm migrations checks", () => {
  const postsColumns = {
    id: uuid("id").primaryKey().notNull(),
    authorId: uuid("author_id").notNull(),
    age: number("age"),
    startedAt: date("started_at").notNull(),
    endedAt: date("ended_at").nullable(),
  };

  test("snapshots checks on tables", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
        check("posts_dates_check")
          .on(columns.startedAt, columns.endedAt)
          .where("started_at < ended_at"),
      ],
    });
    const snapshot = snapshotSchema({ posts });
    const checks = snapshot.tables.posts?.checks;

    expect(Object.keys(checks ?? {})).toEqual([
      "posts_age_check",
      "posts_dates_check",
    ]);
    expect(checks?.posts_age_check).toEqual({
      name: "posts_age_check",
      table: "posts",
      expression: "age > 21",
      columns: ["age"],
    });
    expect(checks?.posts_dates_check?.columns).toEqual([
      "started_at",
      "ended_at",
    ]);
  });

  test("new table renders checks inline in CREATE TABLE", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
        check("posts_dates_check")
          .on(columns.startedAt, columns.endedAt)
          .where("started_at < ended_at"),
      ],
    });
    const ops = diffSchemas(
      emptySchema(),
      snapshotSchema({ posts }),
      getMigrationDialect("postgres"),
    );
    const sql = getMigrationDialect("postgres").render(ops);

    expect(ops.map((op) => op.kind)).toEqual(["createTable"]);
    expect(sql).toContain('CONSTRAINT "posts_age_check" CHECK (age > 21)');
    expect(sql).toContain(
      'CONSTRAINT "posts_dates_check" CHECK (started_at < ended_at)',
    );
  });

  test("adds check to existing table on postgres", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("postgres"),
    );
    const sql = getMigrationDialect("postgres").render(ops);

    expect(ops).toEqual([{ kind: "createCheck", check: expect.any(Object) }]);
    expect(sql).toContain(
      'ALTER TABLE "posts" ADD CONSTRAINT "posts_age_check" CHECK (age > 21)',
    );
  });

  test("sqlite adds check to existing table via recreateTable", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("sqlite"),
    );
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops).toEqual([
      {
        kind: "recreateTable",
        from: expect.any(Object),
        to: expect.any(Object),
      },
    ]);
    expect(sql).toContain('CONSTRAINT "posts_age_check" CHECK (age > 21)');
    expect(sql).not.toContain('ALTER TABLE "posts" ADD CONSTRAINT');
  });

  test("sqlite drops check from existing table via recreateTable", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
      ],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("sqlite"),
    );
    const sql = getMigrationDialect("sqlite").render(ops);

    expect(ops[0]?.kind).toBe("recreateTable");
    expect(sql).toContain('CREATE TABLE "posts__semola_tmp"');
    expect(sql).not.toContain('DROP CONSTRAINT "posts_age_check"');
    expect(sql).not.toContain('CONSTRAINT "posts_age_check" CHECK');
  });

  test("changing a check drops and recreates it", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
      ],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 18"),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("postgres"),
    );

    expect(ops.map((op) => op.kind)).toEqual(["dropCheck", "createCheck"]);
    expect(getMigrationDialect("postgres").render(ops)).toContain(
      'ADD CONSTRAINT "posts_age_check" CHECK (age > 18)',
    );
  });

  test("dropCheck precedes dropColumn for referenced column", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
      ],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: {
        id: postsColumns.id,
        authorId: postsColumns.authorId,
        startedAt: postsColumns.startedAt,
        endedAt: postsColumns.endedAt,
      },
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("postgres"),
    );

    expect(ops.map((op) => op.kind)).toEqual(["dropCheck", "dropColumn"]);
  });

  test("dropped table does not emit dropCheck because checks are inline", () => {
    const posts = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
        check("posts_dates_check")
          .on(columns.startedAt, columns.endedAt)
          .where("started_at < ended_at"),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts }),
      emptySchema(),
      getMigrationDialect("postgres"),
      { strictAddColumn: false },
    );
    const sql = getMigrationDialect("postgres").render(ops);

    expect(ops.map((op) => op.kind)).toEqual(["dropTable"]);
    expect(sql).not.toContain("DROP CONSTRAINT");
  });

  test("assertSchemaSnapshot rejects invalid check snapshot", () => {
    expect(() =>
      assertSchemaSnapshot(
        {
          tables: {
            posts: {
              name: "posts",
              columns: {},
              indexes: {},
              checks: {
                bad: 1,
              },
            },
          },
        },
        "schema.json",
      ),
    ).toThrow("Invalid schema.json");
  });

  test("changes check on() columns via drop and recreate", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_dates_check")
          .on(columns.startedAt)
          .where("started_at IS NOT NULL"),
      ],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_dates_check")
          .on(columns.startedAt, columns.endedAt)
          .where("started_at IS NOT NULL"),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("postgres"),
    );

    expect(ops.map((op) => op.kind)).toEqual(["dropCheck", "createCheck"]);
  });

  test("dropping column not listed in on() does not drop check", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
      ],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: {
        id: postsColumns.id,
        authorId: postsColumns.authorId,
        age: postsColumns.age,
        startedAt: postsColumns.startedAt,
      },
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("postgres"),
    );

    expect(ops.map((op) => op.kind)).toEqual(["dropColumn"]);
  });

  test("postgres dropCheck precedes dropIndex in rendered sql", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      indexes: (columns) => [index("posts_age_idx").on(columns.age)],
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
      ],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: {
        id: postsColumns.id,
        authorId: postsColumns.authorId,
        startedAt: postsColumns.startedAt,
        endedAt: postsColumns.endedAt,
      },
    });
    const sql = getMigrationDialect("postgres").render(
      diffSchemas(
        snapshotSchema({ posts: before }),
        snapshotSchema({ posts: after }),
        getMigrationDialect("postgres"),
      ),
    );

    expect(sql).toContain('DROP CONSTRAINT "posts_age_check"');
    expect(sql.indexOf('DROP CONSTRAINT "posts_age_check"')).toBeLessThan(
      sql.indexOf('DROP INDEX "posts_age_idx"'),
    );
    expect(sql.indexOf('DROP INDEX "posts_age_idx"')).toBeLessThan(
      sql.indexOf('DROP COLUMN "age"'),
    );
  });

  test("removing one check keeps the other", () => {
    const before = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
        check("posts_dates_check")
          .on(columns.startedAt, columns.endedAt)
          .where("started_at < ended_at"),
      ],
    });
    const after = defineTable({
      sqlName: "posts",
      columns: postsColumns,
      checks: (columns) => [
        check("posts_age_check").on(columns.age).where("age > 21"),
      ],
    });
    const ops = diffSchemas(
      snapshotSchema({ posts: before }),
      snapshotSchema({ posts: after }),
      getMigrationDialect("postgres"),
    );

    expect(ops).toEqual([{ kind: "dropCheck", check: expect.any(Object) }]);
    expect(getMigrationDialect("postgres").render(ops)).toContain(
      'ALTER TABLE "posts" DROP CONSTRAINT "posts_dates_check"',
    );
  });

  test("assertSchemaSnapshot rejects whitespace-only check expression", () => {
    const checkName = "posts_age_check";

    expect(() =>
      assertSchemaSnapshot(
        {
          tables: {
            posts: {
              name: "posts",
              columns: {
                age: {
                  name: "age",
                  type: "number",
                  isNullable: true,
                  isPrimaryKey: false,
                  isUnique: false,
                },
              },
              indexes: {},
              checks: {
                [checkName]: {
                  name: checkName,
                  table: "posts",
                  expression: "   ",
                  columns: ["age"],
                },
              },
            },
          },
        },
        "schema.json",
      ),
    ).toThrow("has invalid expression");
  });

  test("assertSchemaSnapshot rejects check with empty columns array", () => {
    expect(() =>
      assertSchemaSnapshot(
        {
          tables: {
            posts: {
              name: "posts",
              columns: {},
              indexes: {},
              checks: {
                bad: {
                  name: "bad",
                  table: "posts",
                  expression: "age > 21",
                  columns: [],
                },
              },
            },
          },
        },
        "schema.json",
      ),
    ).toThrow("Invalid schema.json");
  });
});

describe("orm migrations postgres types and unmanaged tables", () => {
  const render = (
    adapter: "postgres" | "sqlite",
    from: SchemaSnapshot,
    to: SchemaSnapshot,
  ) => {
    const dialect = getMigrationDialect(adapter);

    return dialect.render(diffSchemas(from, to, dialect));
  };

  test("renders integer, bigint, timestamp precision and array columns", () => {
    const events = defineTable({
      sqlName: "events",
      columns: {
        id: integer("id").primaryKey().notNull(),
        bytes: bigint("bytes").notNull(),
        at: date("at", { precision: 3 }).notNull(),
        tags: array(string("tags")).notNull(),
        owners: array(uuid("owners")),
      },
    });
    const to = snapshotSchema({ events });
    const postgres = render("postgres", emptySchema(), to);
    const sqlite = render("sqlite", emptySchema(), to);

    expect(postgres).toContain('"id" INTEGER CONSTRAINT "events_pkey"');
    expect(postgres).toContain('"bytes" BIGINT NOT NULL');
    expect(postgres).toContain('"at" TIMESTAMP(3) NOT NULL');
    expect(postgres).toContain('"tags" TEXT[] NOT NULL');
    expect(postgres).toContain('"owners" UUID[]');
    expect(sqlite).toContain('"bytes" INTEGER NOT NULL');
    expect(sqlite).toContain('"tags" TEXT NOT NULL');
    expect(() => assertSchemaSnapshot(to, "schema.json")).not.toThrow();
  });

  test("creates, extends and drops native postgres enum types", () => {
    const plans = ["basic", "pro"] as const;
    const before = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        plan: enumType("plan", plans, { pgType: "plan" }).notNull(),
        history: array(enumType("history", plans, { pgType: "plan" })),
      },
    });
    const after = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        plan: enumType("plan", [...plans, "team"], { pgType: "plan" }),
        history: array(
          enumType("history", [...plans, "team"], { pgType: "plan" }),
        ),
      },
    });
    const created = render(
      "postgres",
      emptySchema(),
      snapshotSchema({ users: before }),
    );
    const extended = render(
      "postgres",
      snapshotSchema({ users: before }),
      snapshotSchema({ users: after }),
    );
    const dropped = render(
      "postgres",
      snapshotSchema({ users: after }),
      emptySchema(),
    );
    const sqlite = render(
      "sqlite",
      emptySchema(),
      snapshotSchema({ users: before }),
    );

    expect(
      created.indexOf(`CREATE TYPE "plan" AS ENUM ('basic', 'pro');`),
    ).toBe(0);
    expect(created).toContain('"plan" "plan" NOT NULL');
    expect(created).toContain('"history" "plan"[]');
    expect(created).not.toContain("CHECK");
    expect(extended).toContain(
      `ALTER TYPE "plan" ADD VALUE IF NOT EXISTS 'team';`,
    );
    expect(extended).toContain('ALTER COLUMN "plan" DROP NOT NULL');
    expect(extended).not.toContain("CHECK");
    expect(extended).not.toContain('ALTER COLUMN "history"');
    expect(dropped.trim().endsWith('DROP TYPE "plan";')).toBe(true);
    expect(sqlite).not.toContain("CREATE TYPE");
    expect(sqlite).toContain("CHECK (\"plan\" IN ('basic', 'pro'))");
  });

  test("adds a native enum value in its declared position", () => {
    const usersFor = (values: string[]) => {
      return defineTable({
        sqlName: "users",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          level: enumType("level", values, { pgType: "level" }),
        },
      });
    };
    const sql = render(
      "postgres",
      snapshotSchema({ users: usersFor(["low", "high"]) }),
      snapshotSchema({ users: usersFor(["low", "medium", "high", "max"]) }),
    );

    expect(sql).toContain(
      `ALTER TYPE "level" ADD VALUE IF NOT EXISTS 'medium' BEFORE 'high';`,
    );
    expect(sql).toContain(`ALTER TYPE "level" ADD VALUE IF NOT EXISTS 'max';`);
  });

  test("rejects a default on an enum value added in the same migration", () => {
    const usersFor = (values: string[], fallback: string) => {
      return defineTable({
        sqlName: "users",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          level: enumType("level", values, { pgType: "level" }).dbDefault(
            fallback,
          ),
        },
      });
    };
    const before = snapshotSchema({ users: usersFor(["low"], "low") });

    expect(
      render(
        "postgres",
        before,
        snapshotSchema({ users: usersFor(["low", "high"], "low") }),
      ),
    ).toContain(`ADD VALUE IF NOT EXISTS 'high'`);
    expect(() =>
      render(
        "postgres",
        before,
        snapshotSchema({ users: usersFor(["low", "high"], "high") }),
      ),
    ).toThrow("added to enum level in this migration");

    const history = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        levels: array(
          enumType("level", ["low", "high"], { pgType: "level" }),
        ).dbDefault("ARRAY['high']::level[]", { as: "sql" }),
      },
    });

    expect(() =>
      render("postgres", before, snapshotSchema({ users: history })),
    ).toThrow("Column users.level default uses 'high'");

    const checked = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        level: enumType("level", ["low", "high"], { pgType: "level" }),
      },
      checks: (columns) => [
        check("users_level_check").on(columns.level).where("level <> 'high'"),
      ],
    });

    expect(() =>
      render("postgres", before, snapshotSchema({ users: checked })),
    ).toThrow("Check users_level_check uses 'high'");
  });

  test("treats TIMESTAMP and TIMESTAMP(6) as the same type", () => {
    const eventsWith = (precision?: number) => {
      return defineTable({
        sqlName: "events",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          at: date("at", { precision }),
        },
      });
    };

    expect(
      diffSchemas(
        snapshotSchema({ events: eventsWith() }),
        snapshotSchema({ events: eventsWith(6) }),
        getMigrationDialect("postgres"),
      ),
    ).toEqual([]);

    const required = defineTable({
      sqlName: "events",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        at: date("at", { precision: 6 }).notNull(),
      },
    });
    const sql = render(
      "postgres",
      snapshotSchema({ events: eventsWith() }),
      snapshotSchema({ events: required }),
    );

    expect(sql).toContain("SET NOT NULL");
    expect(sql).not.toContain("TYPE");
  });

  test("sqlite ignores column facts its DDL does not use", () => {
    const eventsWith = (precision?: number) => {
      return defineTable({
        sqlName: "events",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          at: date("at", { precision }),
          level: enumType("level", ["low"], { pgType: "level" }),
        },
      });
    };
    const plain = defineTable({
      sqlName: "events",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        at: date("at"),
        level: enumType("level", ["low"]),
      },
    });

    expect(
      render(
        "sqlite",
        snapshotSchema({ events: plain }),
        snapshotSchema({ events: eventsWith(3) }),
      ).trim(),
    ).toBe("");
    const text = defineTable({
      sqlName: "events",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        at: date("at", { precision: 3 }),
        level: string("level"),
      },
    });

    expect(
      render(
        "postgres",
        snapshotSchema({ events: text }),
        snapshotSchema({ events: eventsWith(3) }),
      ),
    ).toContain("cast to enum type level fails");
  });

  test("does not warn about a CHECK when a native enum loses values", () => {
    const usersFor = (values: string[]) => {
      return defineTable({
        sqlName: "users",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          level: enumType("level", values, { pgType: "level" }),
        },
      });
    };
    const sql = render(
      "postgres",
      snapshotSchema({ users: usersFor(["low", "high"]) }),
      snapshotSchema({ users: usersFor(["low"]) }),
    );

    expect(sql).not.toContain("CHECK");
  });

  test("rejects one enum type declared with different values", () => {
    const users = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        plan: enumType("plan", ["a"], { pgType: "plan" }).notNull(),
        other: enumType("other", ["b"], { pgType: "plan" }).notNull(),
      },
    });

    expect(() => snapshotSchema({ users })).toThrow(
      "Enum type plan is declared with different values on different columns",
    );
  });

  test("defineTable primaryKey builds a composite key and unmanaged tables get no DDL", () => {
    const roles = defineTable({
      sqlName: "roles",
      columns: { id: uuid("id").primaryKey().notNull() },
      managed: false,
    });
    const roleToUser = defineTable({
      sqlName: "_RoleToUser",
      columns: {
        roleId: uuid("A")
          .notNull()
          .references(() => roles.columns.id),
        userId: uuid("B").notNull(),
      },
      primaryKey: (columns) => [columns.roleId, columns.userId],
    });
    const snapshot = snapshotSchema({ roles, roleToUser });
    const sql = render("postgres", emptySchema(), snapshot);

    expect(Object.keys(snapshot.tables)).toEqual(["_RoleToUser"]);
    expect(snapshot.tables._RoleToUser?.columns.A).toEqual(
      expect.objectContaining({ isPrimaryKey: true, isNullable: false }),
    );
    expect(sql).toContain(
      'CONSTRAINT "_RoleToUser_pkey" PRIMARY KEY ("A", "B")',
    );
    expect(sql).not.toContain('CREATE TABLE "roles"');
    expect(() =>
      assertSchemaSnapshot(JSON.parse(JSON.stringify(snapshot)), "schema.json"),
    ).not.toThrow();
  });

  test("turning a managed table into an unmanaged one never drops it", () => {
    const columns = { id: uuid("id").primaryKey().notNull() };
    const managed = defineTable({ sqlName: "legacy", columns });
    const unmanaged = defineTable({
      sqlName: "legacy",
      columns,
      managed: false,
    });
    const sql = render(
      "postgres",
      snapshotSchema({ legacy: managed }),
      snapshotSchema({ legacy: unmanaged }),
    );

    expect(sql).not.toContain("DROP TABLE");
    expect(
      render(
        "postgres",
        snapshotSchema({ legacy: unmanaged }),
        snapshotSchema({ legacy: managed }),
      ),
    ).not.toContain("CREATE TABLE");
  });

  test("never creates or drops a native enum type an unmanaged table uses", () => {
    const plan = () => enumType("plan", ["a", "b"], { pgType: "plan" });
    const legacy = defineTable({
      sqlName: "legacy",
      columns: { id: uuid("id").primaryKey().notNull(), plan: plan() },
      managed: false,
    });
    const accounts = defineTable({
      sqlName: "accounts",
      columns: { id: uuid("id").primaryKey().notNull(), plan: plan() },
    });
    const before = snapshotSchema({ legacy });
    const after = snapshotSchema({ legacy, accounts });

    expect(before.unmanagedEnums).toEqual(["plan"]);
    expect(assertSchemaSnapshot(before, "schema.json")).toEqual(before);
    expect(render("postgres", before, after)).not.toContain("CREATE TYPE");
    expect(render("postgres", after, before)).not.toContain("DROP TYPE");
  });

  test("converts columns between native enum types through text", () => {
    const usersFor = (pgType: string) => {
      return defineTable({
        sqlName: "users",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          plan: enumType("plan", ["a"], { pgType }).notNull(),
          history: array(enumType("history", ["a"], { pgType })),
        },
      });
    };
    const sql = render(
      "postgres",
      snapshotSchema({ users: usersFor("plan") }),
      snapshotSchema({ users: usersFor("tier") }),
    );

    expect(sql).toContain('TYPE "tier" USING "plan"::text::"tier"');
    expect(sql).toContain('TYPE "tier"[] USING "history"::text[]::"tier"[]');
  });

  test("a native enum type shared by two columns gets one ADD VALUE and survives dropping one table", () => {
    const usersFor = (values: string[]) => {
      return defineTable({
        sqlName: "users",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          plan: enumType("plan", values, { pgType: "plan" }).notNull(),
          prev: enumType("prev", values, { pgType: "plan" }),
        },
      });
    };
    const posts = defineTable({
      sqlName: "posts",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        plan: enumType("plan", ["a"], { pgType: "plan" }).notNull(),
      },
    });
    const added = render(
      "postgres",
      snapshotSchema({ users: usersFor(["a"]) }),
      snapshotSchema({ users: usersFor(["a", "b"]) }),
    );
    const droppedPosts = render(
      "postgres",
      snapshotSchema({ users: usersFor(["a"]), posts }),
      snapshotSchema({ users: usersFor(["a"]) }),
    );

    expect(added.match(/ADD VALUE/g)).toHaveLength(1);
    expect(droppedPosts).toContain('DROP TABLE "posts"');
    expect(droppedPosts).not.toContain("DROP TYPE");
  });

  test("native enum values with quotes are escaped and renaming the type converts before dropping", () => {
    const usersFor = (pgType: string) => {
      return defineTable({
        sqlName: "users",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          plan: enumType("plan", ["it's", 'a"b'], { pgType }).notNull(),
        },
      });
    };
    const created = render(
      "postgres",
      emptySchema(),
      snapshotSchema({ users: usersFor("plan") }),
    );
    const renamed = render(
      "postgres",
      snapshotSchema({ users: usersFor("plan") }),
      snapshotSchema({ users: usersFor("tier") }),
    );

    expect(created).toContain(`CREATE TYPE "plan" AS ENUM ('it''s', 'a"b');`);
    expect(renamed.indexOf('CREATE TYPE "tier"')).toBeLessThan(
      renamed.indexOf('ALTER COLUMN "plan" TYPE "tier"'),
    );
    expect(renamed.indexOf('ALTER COLUMN "plan" TYPE "tier"')).toBeLessThan(
      renamed.indexOf('DROP TYPE "plan"'),
    );
  });

  test("foreign keys to an unmanaged table are created inline on sqlite and added after the table on postgres", () => {
    const external = defineTable({
      sqlName: "ext",
      columns: { id: uuid("id").primaryKey().notNull() },
      managed: false,
    });
    const child = defineTable({
      sqlName: "child",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        extId: uuid("ext_id").references(() => external.columns.id),
      },
    });
    const snapshot = snapshotSchema({ external, child });
    const postgres = render("postgres", emptySchema(), snapshot);
    const sqlite = render("sqlite", emptySchema(), snapshot);

    expect(postgres).toContain(
      'ADD CONSTRAINT "child_ext_id_fkey" FOREIGN KEY ("ext_id") REFERENCES "ext" ("id")',
    );
    expect(sqlite).toContain('REFERENCES "ext" ("id")');
    expect(snapshot.unmanaged).toEqual(["ext"]);

    const uniqueChild = defineTable({
      sqlName: "child",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        extId: uuid("ext_id")
          .unique()
          .references(() => external.columns.id),
      },
    });
    const altered = render(
      "postgres",
      snapshot,
      snapshotSchema({ external, child: uniqueChild }),
    );

    expect(altered).toContain('DROP CONSTRAINT "child_ext_id_fkey"');
    expect(altered).toContain('ADD CONSTRAINT "child_ext_id_fkey"');
  });

  test("changing the composite key renders one primary key constraint", () => {
    const columnsOf = () => ({
      a: uuid("a").notNull(),
      b: uuid("b").notNull(),
      c: uuid("c").notNull(),
    });
    const ab = defineTable({
      sqlName: "links",
      columns: columnsOf(),
      primaryKey: (columns) => [columns.a, columns.b],
    });
    const bc = defineTable({
      sqlName: "links",
      columns: columnsOf(),
      primaryKey: (columns) => [columns.b, columns.c],
    });
    const sql = render(
      "postgres",
      snapshotSchema({ links: ab }),
      snapshotSchema({ links: bc }),
    );

    expect(sql.match(/PRIMARY KEY/g)).toHaveLength(1);
    expect(sql).toContain('PRIMARY KEY ("b", "c")');
  });
});
