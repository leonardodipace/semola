import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { string, uuid } from "../column/index.js";
import { MigrationError } from "../errors.js";
import {
  PG_ID,
  PG_ID_2,
  resetPostgres,
  SEMOLA_POSTGRES_URL,
} from "../integration-helpers.js";
import { createOrm } from "../orm/index.js";
import { defineTable } from "../table/index.js";
import {
  applyMigrations,
  createMigration,
  loadConfig,
  rollbackMigration,
} from "./runner.js";
import { createMigrationProject } from "./test-project.js";
import type { LoadedConfig } from "./types.js";

const openConfigs: LoadedConfig[] = [];

const openConfig = async (root: string) => {
  const config = await loadConfig(root);

  openConfigs.push(config);

  return config;
};

const closeOpenConfigs = async () => {
  for (const config of openConfigs.splice(0)) {
    await config.db.$raw.close();
  }
};

describe("sqlite migrations integration", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await closeOpenConfigs();

    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  const setupProject = (
    dbUrl: string,
    adapter: "sqlite" | "postgres" = "sqlite",
  ) => createMigrationProject(dirs, dbUrl, adapter);

  test("create, apply, and rollback", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    const folder = await createMigration({
      name: "initialize_database",
      config,
    });

    expect(folder).toContain("initialize_database");

    const up = await Bun.file(
      join(project.migrationsDir, folder, "up.sql"),
    ).text();
    const down = await Bun.file(
      join(project.migrationsDir, folder, "down.sql"),
    ).text();

    expect(up).toContain('CREATE TABLE "users"');
    expect(down).toContain('DROP TABLE "users"');

    const applied = await applyMigrations(config);

    expect(applied).toEqual([folder]);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });

    await db.users.create({
      data: { id: "1", name: "Ada", email: "ada@example.com" },
    });

    const user = await db.users.findFirst({
      where: { email: "ada@example.com" },
    });

    expect(user?.name).toBe("Ada");

    const rolled = await rollbackMigration(config);

    expect(rolled).toBe(folder);

    await expect(
      db.users.findFirst({ where: { email: "ada@example.com" } }),
    ).rejects.toThrow();

    await db.$raw.close();
  });

  test("overlapping migrations restore the client's sqlite pragmas", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const sql = config.db.$raw;

    await sql.unsafe("PRAGMA foreign_keys = ON");
    await sql.unsafe("PRAGMA busy_timeout = 1234");
    await createMigration({ name: "first", config });

    const unsafe = sql.unsafe;
    let second: Promise<unknown> | undefined;

    sql.unsafe = async (text, params) => {
      const rows = await unsafe(text, params);

      if (text === "PRAGMA busy_timeout = 250") {
        second ??= applyMigrations(config);
      }

      return rows;
    };

    await applyMigrations(config);
    await second;
    sql.unsafe = unsafe;

    const [foreignKeys] = await sql.unsafe("PRAGMA foreign_keys");

    expect(Object.values(foreignKeys ?? {})).toEqual([1]);
    expect(await sql.unsafe("PRAGMA busy_timeout")).toEqual([
      { timeout: 1234 },
    ]);
  });

  test("failed apply restores the client's sqlite pragmas", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const sql = config.db.$raw;

    await sql.unsafe("PRAGMA foreign_keys = ON");
    await sql.unsafe("PRAGMA busy_timeout = 1234");
    await createMigration({ name: "first", config });

    const folder = join(project.migrationsDir, "99999999999999999_bad_sql");
    await mkdir(folder);
    await writeFile(
      join(folder, "up.sql"),
      `SELECT * FROM missing_table;
`,
    );
    await writeFile(
      join(folder, "schema.json"),
      `${JSON.stringify({ tables: {} }, null, 2)}
`,
    );

    await expect(applyMigrations(config)).rejects.toThrow();

    const [foreignKeys] = await sql.unsafe("PRAGMA foreign_keys");

    expect(Object.values(foreignKeys ?? {})).toEqual([1]);
    expect(await sql.unsafe("PRAGMA busy_timeout")).toEqual([
      { timeout: 1234 },
    ]);
  });

  test("sqlite recreate copies existing rows", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });

    await db.users.create({
      data: { id: "1", name: "Ada", email: "ada@example.com" },
    });

    const nextUsers = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull().dbDefault("anon"),
        email: string("email").notNull().unique(),
      },
    });
    const nextConfig = {
      ...config,
      db: {
        ...config.db,
        $config: { ...config.db.$config, tables: { users: nextUsers } },
      },
    };
    const folder = await createMigration({
      name: "name_default",
      config: nextConfig,
    });
    const up = await Bun.file(
      join(project.migrationsDir, folder, "up.sql"),
    ).text();

    expect(up).toContain("INSERT INTO");

    await applyMigrations(nextConfig);

    const user = await db.users.findFirst({
      where: { email: "ada@example.com" },
    });

    expect(user?.name).toBe("Ada");

    await db.$raw.close();
  });

  test("rejects apply when schema.json is missing", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const folder = join(project.migrationsDir, "20240101000000_broken");

    await mkdir(folder);
    await writeFile(
      join(folder, "up.sql"),
      'CREATE TABLE "users" (id TEXT);\n',
    );

    await expect(applyMigrations(config)).rejects.toThrow("Could not read");

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });
    const tables = [
      ...(await db.$raw.unsafe(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'`,
      )),
    ];

    expect(tables).toHaveLength(0);

    await db.$raw.close();
  });

  test("applies defaults that contain semicolons", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const nextUsers = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
        email: string("email").notNull().unique(),
        note: string("note").notNull().dbDefault("a;b"),
      },
    });
    const nextConfig = {
      ...config,
      db: {
        ...config.db,
        $config: { ...config.db.$config, tables: { users: nextUsers } },
      },
    };

    await createMigration({ name: "note_default", config: nextConfig });
    await applyMigrations(nextConfig);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: nextUsers },
    });

    await db.$raw.unsafe(
      `INSERT INTO users (id, name, email) VALUES ('1', 'Ada', 'ada@example.com')`,
    );

    const user = await db.users.findFirst({
      where: { email: "ada@example.com" },
    });

    expect(user?.note).toBe("a;b");

    await db.$raw.close();
  });

  test("applies defaults with escaped quotes and comment semicolons", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const nextUsers = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
        email: string("email").notNull().unique(),
        note: string("note").notNull().dbDefault("it's"),
      },
    });
    const nextConfig = {
      ...config,
      db: {
        ...config.db,
        $config: { ...config.db.$config, tables: { users: nextUsers } },
      },
    };
    const folder = await createMigration({
      name: "escaped_quote",
      config: nextConfig,
    });
    const upPath = join(project.migrationsDir, folder, "up.sql");
    const up = await Bun.file(upPath).text();

    await writeFile(
      upPath,
      up.replace("\n\n", "\n-- keep ; in comments\n/* also ; in blocks */\n\n"),
    );
    await applyMigrations(nextConfig);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: nextUsers },
    });

    await db.$raw.unsafe(
      `INSERT INTO users (id, name, email) VALUES ('1', 'Ada', 'ada@example.com')`,
    );

    const user = await db.users.findFirst({
      where: { email: "ada@example.com" },
    });

    expect(user?.note).toBe("it's");

    await db.$raw.close();
  });

  test("rejects apply when history does not match files", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);
    await mkdir(join(project.migrationsDir, "00000000000000_gap"));

    await expect(applyMigrations(config)).rejects.toThrow(
      "does not match files",
    );
  });

  test("apply fails sqlite foreign key checks before commit", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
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
    const schemaPath = join(project.root, "db.ts");

    await writeFile(
      schemaPath,
      `
import { createOrm, defineTable, uuid } from ${JSON.stringify(join(import.meta.dir, "../index.ts"))};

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
    authorId: uuid("author_id").notNull().references(() => authors.columns.id),
  },
});

export const db = createOrm({
  client: new Bun.SQL(${JSON.stringify(dbFile)}, { adapter: "sqlite" }),
  tables: { authors, posts },
});
`,
    );

    const config = await openConfig(project.root);

    await createMigration({ name: "init", config });
    await applyMigrations(config);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { authors, posts },
    });

    await db.authors.create({ data: { id: "a1" } });
    await db.posts.create({ data: { id: "p1", authorId: "a1" } });
    await db.$raw.close();

    const folder = join(project.migrationsDir, "99999999999999999_drop_parent");
    await mkdir(folder);
    await writeFile(join(folder, "up.sql"), `DROP TABLE "authors";\n`);

    await writeFile(
      join(folder, "schema.json"),

      `${JSON.stringify({ tables: {} }, null, 2)}\n`,
    );

    await expect(applyMigrations(config)).rejects.toThrow(
      "Foreign key check failed",
    );

    const check = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { authors, posts },
    });
    const author = await check.authors.findFirst({ where: { id: "a1" } });

    expect(author?.id).toBe("a1");

    await check.$raw.close();
  });

  test("rollback then re-apply restores the schema", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const folder = await createMigration({ name: "first", config });

    await applyMigrations(config);
    expect(await rollbackMigration(config)).toBe(folder);
    expect(await applyMigrations(config)).toEqual([folder]);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });

    await db.users.create({
      data: { id: "1", name: "Ada", email: "ada@example.com" },
    });

    expect(
      (
        await db.users.findFirst({
          where: { email: "ada@example.com" },
        })
      )?.name,
    ).toBe("Ada");

    await db.$raw.close();
  });

  test("stacked create/apply/rollback unwinds only the latest migration", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const nextUsers = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
        email: string("email").notNull().unique(),
        bio: string("bio"),
      },
    });
    const nextConfig = {
      ...config,
      db: {
        ...config.db,
        $config: { ...config.db.$config, tables: { users: nextUsers } },
      },
    };
    const second = await createMigration({
      name: "add_bio",
      config: nextConfig,
    });

    await applyMigrations(nextConfig);

    expect(await rollbackMigration(nextConfig)).toBe(second);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });
    const cols = [...(await db.$raw.unsafe(`PRAGMA table_info("users")`))].map(
      (row) => row.name,
    );

    expect(cols).toContain("email");
    expect(cols).not.toContain("bio");

    await db.$raw.close();
  });

  test("failed apply SQL rolls back the transaction", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const folder = join(project.migrationsDir, "99999999999999999_bad_sql");
    await mkdir(folder);
    await writeFile(
      join(folder, "up.sql"),
      `SELECT * FROM definitely_missing;\n`,
    );

    await writeFile(
      join(folder, "schema.json"),

      `${JSON.stringify({ tables: {} }, null, 2)}\n`,
    );

    await expect(applyMigrations(config)).rejects.toThrow();

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });
    const history = [
      ...(await db.$raw.unsafe(`SELECT name FROM _semola_migrations`)),
    ];
    const userTables = [
      ...(await db.$raw.unsafe(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'`,
      )),
    ];

    expect(history).toHaveLength(1);
    expect(userTables).toHaveLength(1);

    await db.$raw.close();
  });

  test("upgrades an old history table without up_checksum", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await config.db.$raw.unsafe(
      "CREATE TABLE _semola_migrations (name TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL, schema TEXT NOT NULL)",
    );

    await applyMigrations(config);
    await applyMigrations(config);

    const columns = await config.db.$raw.unsafe(
      "PRAGMA table_info(_semola_migrations)",
    );

    expect(columns.map((column) => column.name)).toContain("up_checksum");
  });

  test("unique constant default fails apply when the table already has multiple rows", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });

    await db.users.create({
      data: { id: "1", name: "Ada", email: "ada@example.com" },
    });
    await db.users.create({
      data: { id: "2", name: "Grace", email: "grace@example.com" },
    });
    await db.$raw.close();

    const nextUsers = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
        email: string("email").notNull().unique(),
        role: string("role").notNull().unique().dbDefault("member"),
      },
    });
    const nextConfig = {
      ...config,
      db: {
        ...config.db,
        $config: { ...config.db.$config, tables: { users: nextUsers } },
      },
    };

    await createMigration({ name: "add_role", config: nextConfig });

    await expect(applyMigrations(nextConfig)).rejects.toThrow();

    const check = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });
    const cols = [
      ...(await check.$raw.unsafe(`PRAGMA table_info("users")`)),
    ].map((row) => row.name);

    expect(cols).not.toContain("role");

    await check.$raw.close();
  });

  test("rollback fails when re-adding NOT NULL without default would break existing rows", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const withoutName = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email").notNull().unique(),
      },
    });
    const nextConfig = {
      ...config,
      db: {
        ...config.db,
        $config: { ...config.db.$config, tables: { users: withoutName } },
      },
    };

    await createMigration({
      name: "drop_name",
      config: nextConfig,
      allowDestructive: true,
    });
    await applyMigrations(nextConfig);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: withoutName },
    });

    await db.users.create({
      data: { id: "1", email: "ada@example.com" },
    });
    await db.$raw.close();

    await expect(rollbackMigration(nextConfig)).rejects.toThrow();
  });

  test("rollback runs foreign key checks before commit", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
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

    await writeFile(
      join(project.root, "db.ts"),
      `
import { createOrm, defineTable, uuid } from ${JSON.stringify(join(import.meta.dir, "../index.ts"))};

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
    authorId: uuid("author_id").notNull().references(() => authors.columns.id),
  },
});

export const db = createOrm({
  client: new Bun.SQL(${JSON.stringify(dbFile)}, { adapter: "sqlite" }),
  tables: { authors, posts },
});
`,
    );

    const config = await openConfig(project.root);

    await createMigration({ name: "init", config });
    await applyMigrations(config);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { authors, posts },
    });

    await db.authors.create({ data: { id: "a1" } });
    await db.posts.create({ data: { id: "p1", authorId: "a1" } });
    await db.$raw.close();

    const folder = await createMigration({
      name: "noop_for_rollback_fk",
      config: {
        ...config,
        db: {
          ...config.db,
          $config: {
            ...config.db.$config,
            tables: {
              authors,
              posts,
              tags: defineTable({
                sqlName: "tags",
                columns: {
                  id: uuid("id").primaryKey().notNull(),
                },
              }),
            },
          },
        },
      },
    });

    await applyMigrations({
      ...config,
      db: {
        ...config.db,
        $config: {
          ...config.db.$config,
          tables: {
            authors,
            posts,
            tags: defineTable({
              sqlName: "tags",
              columns: {
                id: uuid("id").primaryKey().notNull(),
              },
            }),
          },
        },
      },
    });

    // Break FK integrity, then craft a down that would commit orphan state
    // if foreign_key_check were skipped: replace down.sql with DROP authors.
    await writeFile(
      join(project.migrationsDir, folder, "down.sql"),
      `DROP TABLE "authors";\n`,
    );

    await expect(rollbackMigration(config)).rejects.toThrow(
      "Foreign key check failed",
    );
  });

  test("each pending migration commits in its own transaction", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const first = join(project.migrationsDir, "20240101000000000_first");
    const second = join(project.migrationsDir, "20240102000000000_second");
    const schemaJson = `${JSON.stringify({ tables: {} }, null, 2)}\n`;

    await mkdir(first);
    await mkdir(second);
    await writeFile(
      join(first, "up.sql"),
      `CREATE TABLE "scratch" ("id" TEXT);\n`,
    );
    await writeFile(join(first, "schema.json"), schemaJson);
    await writeFile(
      join(second, "up.sql"),
      `SELECT * FROM definitely_missing;\n`,
    );
    await writeFile(join(second, "schema.json"), schemaJson);

    await expect(applyMigrations(config)).rejects.toThrow();

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });
    const history = [
      ...(await db.$raw.unsafe(
        `SELECT name FROM _semola_migrations ORDER BY name`,
      )),
    ];
    const scratch = [
      ...(await db.$raw.unsafe(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'scratch'`,
      )),
    ];

    expect(history).toEqual([{ name: "20240101000000000_first" }]);
    expect(scratch).toHaveLength(1);

    await db.$raw.close();
  });

  test("concurrent apply does not double-apply the same migration", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "init", config });

    const results = await Promise.allSettled([
      applyMigrations(config),
      applyMigrations(config),
    ]);
    const appliedNames = results.flatMap((result) =>
      result.status === "fulfilled" ? result.value : [],
    );

    expect(results.some((result) => result.status === "fulfilled")).toBe(true);
    expect(new Set(appliedNames).size).toBe(appliedNames.length);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });
    const history = [
      ...(await db.$raw.unsafe(
        `SELECT name FROM _semola_migrations ORDER BY name`,
      )),
    ];

    expect(history).toHaveLength(1);

    await db.$raw.close();
  });

  test("rejects apply when history has an extra applied entry", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });
    await db.$raw.unsafe(
      `INSERT INTO _semola_migrations (name, applied_at, schema) SELECT '99999999999999999_extra', applied_at, schema FROM _semola_migrations LIMIT 1`,
    );

    await db.$raw.close();

    await expect(applyMigrations(config)).rejects.toThrow(MigrationError);
  });

  test("failed rollback keeps the migration in history", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const withoutName = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        email: string("email").notNull().unique(),
      },
    });
    const nextConfig = {
      ...config,
      db: {
        ...config.db,
        $config: { ...config.db.$config, tables: { users: withoutName } },
      },
    };
    const folder = await createMigration({
      name: "drop_name",
      config: nextConfig,
      allowDestructive: true,
    });

    await applyMigrations(nextConfig);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: withoutName },
    });

    await db.users.create({
      data: { id: "1", email: "ada@example.com" },
    });
    await db.$raw.close();

    await expect(rollbackMigration(nextConfig)).rejects.toThrow();

    const check = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: withoutName },
    });
    const history = [
      ...(await check.$raw.unsafe(
        `SELECT name FROM _semola_migrations ORDER BY name`,
      )),
    ];

    expect(history.map((row) => row.name)).toContain(folder);

    await check.$raw.close();
  });

  test("dropping a table end-to-end via create, apply, and rollback", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const authors = defineTable({
      sqlName: "authors",
      columns: {
        id: uuid("id").primaryKey().notNull(),
      },
    });
    const withAuthors = {
      ...config,
      db: {
        ...config.db,
        $config: {
          ...config.db.$config,
          tables: { users: project.users, authors },
        },
      },
    };
    const addFolder = await createMigration({
      name: "add_authors",
      config: withAuthors,
    });

    await applyMigrations(withAuthors);

    const withoutAuthors = {
      ...config,
      db: {
        ...config.db,
        $config: { ...config.db.$config, tables: { users: project.users } },
      },
    };
    const dropFolder = await createMigration({
      name: "drop_authors",
      config: withoutAuthors,
      allowDestructive: true,
    });
    const up = await Bun.file(
      join(project.migrationsDir, dropFolder, "up.sql"),
    ).text();

    expect(up).toContain('DROP TABLE "authors"');
    expect(up).toContain("-- warning:");

    await applyMigrations(withoutAuthors);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });
    const tables = [
      ...(await db.$raw.unsafe(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'authors'`,
      )),
    ];

    expect(tables).toHaveLength(0);

    expect(await rollbackMigration(withoutAuthors)).toBe(dropFolder);

    const restored = [
      ...(await db.$raw.unsafe(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'authors'`,
      )),
    ];

    expect(restored).toHaveLength(1);
    expect(addFolder).toContain("add_authors");

    await db.$raw.close();
  });

  test("latest history schema matches the latest schema.json after stacked apply", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const nextUsers = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
        email: string("email").notNull().unique(),
        bio: string("bio"),
      },
    });
    const nextConfig = {
      ...config,
      db: {
        ...config.db,
        $config: { ...config.db.$config, tables: { users: nextUsers } },
      },
    };
    const second = await createMigration({
      name: "add_bio",
      config: nextConfig,
    });
    const expected = JSON.parse(
      await Bun.file(join(project.migrationsDir, second, "schema.json")).text(),
    );

    await applyMigrations(nextConfig);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: nextUsers },
    });
    const rows = [
      ...(await db.$raw.unsafe(
        `SELECT name, schema FROM _semola_migrations ORDER BY name DESC LIMIT 1`,
      )),
    ];

    expect(rows[0]?.name).toBe(second);

    const stored =
      typeof rows[0]?.schema === "string"
        ? JSON.parse(rows[0].schema)
        : rows[0]?.schema;

    expect(stored).toEqual(expected);
    expect(stored?.tables?.users?.columns?.bio).toBeDefined();

    await db.$raw.close();
  });

  test("failed pending migration can be fixed and re-applied", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const folder = join(project.migrationsDir, "99999999999999999_fixme");
    const schemaJson = `${JSON.stringify({ tables: {} }, null, 2)}\n`;

    await mkdir(folder);
    await writeFile(
      join(folder, "up.sql"),
      `SELECT * FROM definitely_missing;\n`,
    );
    await writeFile(join(folder, "schema.json"), schemaJson);

    await expect(applyMigrations(config)).rejects.toThrow();

    await writeFile(join(folder, "up.sql"), `SELECT 1;\n`);

    await writeFile(join(folder, "schema.json"), schemaJson);

    expect(await applyMigrations(config)).toEqual(["99999999999999999_fixme"]);
  });

  test("renames a table without dropping rows", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const seed = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });

    await seed.users.create({
      data: { id: "1", name: "Ada", email: "ada@example.com" },
    });
    await seed.$raw.close();

    const people = defineTable({
      sqlName: "people",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
        email: string("email").notNull().unique(),
      },
    });
    const nextConfig = {
      ...config,
      db: {
        ...config.db,
        $config: { ...config.db.$config, tables: { people } },
      },
    };
    const folder = await createMigration({
      name: "rename_users",
      config: nextConfig,
      onRename: () => "users",
    });
    const up = await Bun.file(
      join(project.migrationsDir, folder, "up.sql"),
    ).text();
    const down = await Bun.file(
      join(project.migrationsDir, folder, "down.sql"),
    ).text();

    expect(up).toContain('ALTER TABLE "users" RENAME TO "people"');
    expect(up).not.toContain("DROP TABLE");
    expect(down).toContain('ALTER TABLE "people" RENAME TO "users"');

    await applyMigrations(nextConfig);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { people },
    });
    const row = await db.people.findFirst({ where: { id: "1" } });

    expect(row?.email).toBe("ada@example.com");

    await rollbackMigration(nextConfig);
    await db.$raw.close();

    const restored = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });

    expect((await restored.users.findFirst({ where: { id: "1" } }))?.name).toBe(
      "Ada",
    );

    await restored.$raw.close();
  });

  test("createMigration throws on possible table rename without onRename", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const people = defineTable({
      sqlName: "people",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
        email: string("email").notNull().unique(),
      },
    });

    await expect(
      createMigration({
        name: "people",
        config: {
          ...config,
          db: {
            ...config.db,
            $config: { ...config.db.$config, tables: { people } },
          },
        },
      }),
    ).rejects.toThrow("Possible table rename");
  });

  test("createMigration requires allowDestructive for drops", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const withoutEmail = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        name: string("name").notNull(),
      },
    });

    await expect(
      createMigration({
        name: "drop_email",
        config: {
          ...config,
          db: {
            ...config.db,
            $config: { ...config.db.$config, tables: { users: withoutEmail } },
          },
        },
      }),
    ).rejects.toThrow("allowDestructive");
  });

  test("rejects apply when an applied up.sql checksum drifts", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const folder = await createMigration({ name: "first", config });

    await applyMigrations(config);
    await Bun.write(
      join(project.migrationsDir, folder, "up.sql"),
      "SELECT 1;\n",
    );

    await expect(applyMigrations(config)).rejects.toThrow("checksum");
  });

  test("accepts CRLF line endings in an applied up.sql checksum", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const folder = await createMigration({ name: "first", config });

    await applyMigrations(config);

    const upPath = join(project.migrationsDir, folder, "up.sql");
    const upSql = await Bun.file(upPath).text();

    await Bun.write(upPath, upSql.replaceAll("\n", "\r\n"));

    expect(await applyMigrations(config)).toEqual([]);
  });

  const configImport = JSON.stringify(join(import.meta.dir, "../../config.ts"));
  const schemaConfig = `
import { defineConfig } from ${configImport};

export default defineConfig({ orm: { schema: "./db.ts" } });
`;

  test.each([
    ["semola.config.ts is missing", {}, "Could not load semola.config.ts"],
    [
      "config has no orm.schema",
      {
        config: `import { defineConfig } from ${configImport};\n\nexport default defineConfig({});\n`,
      },
      "must default-export defineConfig",
    ],
    [
      "the schema module has no ORM client",
      { config: schemaConfig, db: "export const nope = 1;\n" },
      "Schema module must export a createOrm() client",
    ],
    [
      "the schema module needs Bun",
      {
        config: schemaConfig,
        db: `throw new ReferenceError("Bun is not defined");\n`,
      },
      "bunx --bun semola",
    ],
  ])("loadConfig fails when %s", async (_, files: {
    config?: string;
    db?: string;
  }, message) => {
    const root = await mkdtemp(join(tmpdir(), "semola-mig-"));
    dirs.push(root);

    if (files.config) {
      await writeFile(join(root, "semola.config.ts"), files.config);
    }

    if (files.db) {
      await writeFile(join(root, "db.ts"), files.db);
    }

    await expect(loadConfig(root)).rejects.toThrow(message);
  });

  test("fails create when pending migrations exist", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });

    await expect(createMigration({ name: "second", config })).rejects.toThrow(
      "Apply pending migrations before creating a new one",
    );
  });

  test("fails create when schema unchanged", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    await expect(createMigration({ name: "noop", config })).rejects.toThrow(
      "No schema changes to migrate",
    );
  });

  test("rejects an empty migration name", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await expect(createMigration({ name: "???", config })).rejects.toThrow(
      "Invalid migration name",
    );
  });

  test("rejects apply when up.sql has no SQL", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const folder = join(project.migrationsDir, "20240101000000_empty_body");

    await mkdir(folder);
    await writeFile(join(folder, "up.sql"), "-- comment only\n");
    await writeFile(
      join(folder, "schema.json"),
      `${JSON.stringify({ tables: {} }, null, 2)}\n`,
    );

    await expect(applyMigrations(config)).rejects.toThrow(
      "has no SQL statements to apply",
    );
  });

  test("rejects apply when schema.json JSON is invalid", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const folder = join(project.migrationsDir, "20240101000000000_bad_header");

    await mkdir(folder);
    await writeFile(join(folder, "up.sql"), "SELECT 1;\n");
    await writeFile(join(folder, "schema.json"), "{nope}\n");

    await expect(applyMigrations(config)).rejects.toThrow("Invalid Migration");
  });

  test("apply treats a missing migrations directory as empty", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await rm(project.migrationsDir, { recursive: true });

    expect(await applyMigrations(config)).toEqual([]);
  });

  test("rollback fails when no migrations are applied", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await expect(rollbackMigration(config)).rejects.toThrow(
      "No migrations to rollback",
    );
  });

  test("concurrent rollback does not run the same down.sql twice", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const folder = await createMigration({ name: "init", config });

    await applyMigrations(config);

    const results = await Promise.allSettled([
      rollbackMigration(config),
      rollbackMigration(config),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    expect(fulfilled).toEqual([{ status: "fulfilled", value: folder }]);
    expect(rejected).toHaveLength(1);

    for (const result of rejected) {
      if (result.status !== "rejected") continue;

      expect(String(result.reason)).toMatch(/locked|BUSY|already rolled back/i);
    }

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });
    const history = [
      ...(await db.$raw.unsafe(
        `SELECT name FROM _semola_migrations ORDER BY name`,
      )),
    ];
    const tables = [
      ...(await db.$raw.unsafe(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'`,
      )),
    ];

    expect(history).toHaveLength(0);
    expect(tables).toHaveLength(0);

    await db.$raw.close();
  });

  test("renames a column without dropping values", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const seed = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });

    await seed.users.create({
      data: { id: "1", name: "Ada", email: "ada@example.com" },
    });
    await seed.$raw.close();

    const nextUsers = defineTable({
      sqlName: "users",
      columns: {
        id: uuid("id").primaryKey().notNull(),
        fullName: string("fullName").notNull(),
        email: string("email").notNull().unique(),
      },
    });
    const nextConfig = {
      ...config,
      db: {
        ...config.db,
        $config: { ...config.db.$config, tables: { users: nextUsers } },
      },
    };
    const folder = await createMigration({
      name: "rename_name",
      config: nextConfig,
      onRename: () => "name",
    });
    const up = await Bun.file(
      join(project.migrationsDir, folder, "up.sql"),
    ).text();

    expect(up).toContain(
      'ALTER TABLE "users" RENAME COLUMN "name" TO "fullName"',
    );

    await applyMigrations(nextConfig);

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: nextUsers },
    });

    expect((await db.users.findFirst({ where: { id: "1" } }))?.fullName).toBe(
      "Ada",
    );

    await db.$raw.close();
  });
});

if (SEMOLA_POSTGRES_URL) {
  const url = SEMOLA_POSTGRES_URL;

  describe("postgres migrations integration", () => {
    const dirs: string[] = [];
    const id = PG_ID;
    const id2 = PG_ID_2;

    afterEach(async () => {
      await closeOpenConfigs();

      for (const dir of dirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
      }
    });

    const resetDb = () => resetPostgres(url);

    const setupProject = () => createMigrationProject(dirs, url, "postgres");

    const openDb = <T extends Record<string, ReturnType<typeof defineTable>>>(
      tables: T,
    ) =>
      createOrm({
        client: new Bun.SQL(url, { adapter: "postgres" }),
        tables,
      });

    test("create, apply, and rollback", async () => {
      await resetDb();

      const project = await setupProject();
      const config = await openConfig(project.root);
      const folder = await createMigration({
        name: "initialize_database",
        config,
      });
      const applied = await applyMigrations(config);

      expect(applied).toEqual([folder]);

      const db = openDb({ users: project.users });

      await db.users.create({
        data: { id, name: "Ada", email: "ada@example.com" },
      });

      expect(
        (await db.users.findFirst({ where: { email: "ada@example.com" } }))
          ?.name,
      ).toBe("Ada");

      const rolled = await rollbackMigration(config);

      expect(rolled).toBe(folder);

      await expect(
        db.users.findFirst({ where: { email: "ada@example.com" } }),
      ).rejects.toThrow();

      await db.$raw.close();
    });

    test("renames constraints so later unique drops still apply", async () => {
      await resetDb();

      const project = await setupProject();
      const config = await openConfig(project.root);

      await createMigration({ name: "first", config });
      await applyMigrations(config);

      const people = defineTable({
        sqlName: "people",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          name: string("name").notNull(),
          email: string("email").notNull().unique(),
        },
      });
      const renamed = {
        ...config,
        db: {
          ...config.db,
          $config: { ...config.db.$config, tables: { people } },
        },
      };

      await createMigration({
        name: "rename_users",
        config: renamed,
        onRename: () => "users",
      });
      await applyMigrations(renamed);

      const withoutUnique = defineTable({
        sqlName: "people",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          name: string("name").notNull(),
          email: string("email").notNull(),
        },
      });
      const next = {
        ...renamed,
        db: {
          ...renamed.db,
          $config: { ...renamed.db.$config, tables: { people: withoutUnique } },
        },
      };

      await createMigration({
        name: "drop_email_unique",
        config: next,
        allowDestructive: true,
      });
      await applyMigrations(next);

      const db = openDb({ people: withoutUnique });

      await db.people.create({
        data: { id, name: "Ada", email: "same@example.com" },
      });
      await db.people.create({
        data: { id: id2, name: "Grace", email: "same@example.com" },
      });

      expect(
        (await db.people.findMany({ where: { email: "same@example.com" } }))
          .length,
      ).toBe(2);

      await db.$raw.close();
    });

    test("creates foreign keys between tables", async () => {
      await resetDb();

      const project = await setupProject();
      const config = await openConfig(project.root);

      await createMigration({ name: "first", config });
      await applyMigrations(config);

      const posts = defineTable({
        sqlName: "posts",
        columns: {
          id: uuid("id").primaryKey().notNull(),
          title: string("title").notNull(),
          authorId: uuid("author_id")
            .notNull()
            .references(() => project.users.columns.id),
        },
      });
      const nextConfig = {
        ...config,
        db: {
          ...config.db,
          $config: {
            ...config.db.$config,
            tables: { users: project.users, posts },
          },
        },
      };

      await createMigration({ name: "add_posts", config: nextConfig });
      await applyMigrations(nextConfig);

      const db = openDb({ users: project.users, posts });

      await db.users.create({
        data: { id, name: "Ada", email: "ada@example.com" },
      });
      await db.posts.create({
        data: { id: id2, title: "Hello", authorId: id },
      });

      expect((await db.posts.findFirst({ where: { id: id2 } }))?.authorId).toBe(
        id,
      );

      await expect(
        db.posts.create({
          data: {
            id: "33333333-3333-3333-3333-333333333333",
            title: "Missing",
            authorId: "44444444-4444-4444-4444-444444444444",
          },
        }),
      ).rejects.toThrow();

      await db.$raw.close();
    });

    test("failed apply SQL rolls back the transaction", async () => {
      await resetDb();

      const project = await setupProject();
      const config = await openConfig(project.root);

      await createMigration({ name: "first", config });
      await applyMigrations(config);

      const folder = join(project.migrationsDir, "99999999999999999_bad_sql");
      await mkdir(folder);
      await writeFile(
        join(folder, "up.sql"),
        `SELECT * FROM definitely_missing;\n`,
      );

      await writeFile(
        join(folder, "schema.json"),

        `${JSON.stringify({ tables: {} }, null, 2)}\n`,
      );

      await expect(applyMigrations(config)).rejects.toThrow();

      const db = openDb({ users: project.users });
      const history = [
        ...(await db.$raw.unsafe(`SELECT name FROM _semola_migrations`)),
      ];
      const userTables = [
        ...(await db.$raw.unsafe(`
          SELECT table_name AS name
          FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'users'
        `)),
      ];

      expect(history).toHaveLength(1);
      expect(userTables).toHaveLength(1);

      await db.$raw.close();
    });
  });
}
