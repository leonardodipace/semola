import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mightThrow } from "../../errors/index.js";
import {
  array,
  bigint,
  date,
  enumType,
  integer,
  string,
  uuid,
} from "../column/index.js";
import { MigrationError } from "../errors.js";
import {
  PG_ID,
  PG_ID_2,
  postgresDrivers,
  resetPostgres,
  SEMOLA_POSTGRES_URL,
} from "../integration-helpers.js";
import { createOrm } from "../orm/index.js";
import { defineTable } from "../table/index.js";
import type { Table } from "../table/types.js";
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

    const [history] = [
      ...(await db.$raw.unsafe(
        `SELECT name, applied_at, schema FROM _semola_migrations`,
      )),
    ];
    const snapshot = await Bun.file(
      join(project.migrationsDir, folder, "schema.json"),
    ).json();

    expect(history?.name).toBe(folder);
    expect(Number.isNaN(Date.parse(String(history?.applied_at)))).toBe(false);
    expect(JSON.parse(String(history?.schema))).toEqual(snapshot);

    const rolled = await rollbackMigration(config);

    expect(rolled).toBe(folder);

    await expect(
      db.users.findFirst({ where: { email: "ada@example.com" } }),
    ).rejects.toThrow();

    await db.$raw.close();
  });

  test("migrations restore the client's sqlite pragmas", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const sql = config.db.$raw;

    await sql.unsafe("PRAGMA foreign_keys = ON");
    await sql.unsafe("PRAGMA busy_timeout = 1234");

    await createMigration({ name: "first", config });
    await applyMigrations(config);
    await rollbackMigration(config);

    const [foreignKeys] = await sql.unsafe("PRAGMA foreign_keys");

    expect(Object.values(foreignKeys ?? {})).toEqual([1]);
    expect(await sql.unsafe("PRAGMA busy_timeout")).toEqual([
      { timeout: 1234 },
    ]);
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

  test("fails create when schema unchanged", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    await expect(createMigration({ name: "noop", config })).rejects.toThrow(
      MigrationError,
    );
    await expect(createMigration({ name: "noop", config })).rejects.toThrow(
      "No schema changes to migrate",
    );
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

    const [row] = [...(await db.$raw.unsafe(`SELECT role FROM users`))];

    expect(row?.role).toBe("member");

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

  test("rollback fails when no migrations are applied", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await expect(rollbackMigration(config)).rejects.toThrow(
      "No migrations to rollback",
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

  test("loadConfig fails when semola.config.ts is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "semola-mig-"));
    dirs.push(root);

    await expect(loadConfig(root)).rejects.toThrow(
      "Could not load semola.config.ts",
    );
  });

  test("loadConfig fails when the schema module has no ORM client", async () => {
    const root = await mkdtemp(join(tmpdir(), "semola-mig-"));
    dirs.push(root);

    await writeFile(join(root, "db.ts"), "export const nope = 1;\n");
    await writeFile(
      join(root, "semola.config.ts"),
      `
import { defineConfig } from ${JSON.stringify(join(import.meta.dir, "../../config.ts"))};

export default defineConfig({
  orm: { schema: "./db.ts" },
});
`,
    );

    await expect(loadConfig(root)).rejects.toThrow(
      "Schema module must export a createOrm() client",
    );
  });

  test("rejects apply when an applied migration folder is missing", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const folder = await createMigration({ name: "first", config });

    await applyMigrations(config);
    await rm(join(project.migrationsDir, folder), {
      recursive: true,
      force: true,
    });

    await expect(applyMigrations(config)).rejects.toThrow(
      "missing from the migrations directory",
    );
  });

  test("applies multiple pending migrations in folder order", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const first = join(project.migrationsDir, "20240101000000000_first");
    const second = join(project.migrationsDir, "20240102000000000_second");
    const schemaJson = `${JSON.stringify({ tables: {} }, null, 2)}\n`;

    await mkdir(first);
    await mkdir(second);
    await writeFile(join(first, "up.sql"), `SELECT 1;\n`);

    await writeFile(join(first, "schema.json"), schemaJson);
    await writeFile(join(second, "up.sql"), `SELECT 1;\n`);

    await writeFile(join(second, "schema.json"), schemaJson);

    expect(await applyMigrations(config)).toEqual([
      "20240101000000000_first",
      "20240102000000000_second",
    ]);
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

  test("lists pending migration names when create is blocked", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const folder = await createMigration({ name: "first", config });

    await expect(createMigration({ name: "second", config })).rejects.toThrow(
      folder,
    );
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
    await expect(
      createMigration({ name: "noop", config: nextConfig }),
    ).rejects.toThrow("No schema changes to migrate");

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

  test("failed apply SQL rolls back and can be fixed and re-applied", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await createMigration({ name: "first", config });
    await applyMigrations(config);

    const folder = join(project.migrationsDir, "99999999999999999_bad_sql");
    await mkdir(folder);
    await writeFile(
      join(folder, "up.sql"),
      `CREATE TABLE rollback_probe (id INTEGER);
SELECT * FROM definitely_missing;
`,
    );

    await writeFile(
      join(folder, "schema.json"),
      `${JSON.stringify({ tables: {} }, null, 2)}
`,
    );

    await expect(applyMigrations(config)).rejects.toThrow();

    const db = createOrm({
      client: new Bun.SQL(dbFile, { adapter: "sqlite" }),
      tables: { users: project.users },
    });
    const history = [
      ...(await db.$raw.unsafe(`SELECT name FROM _semola_migrations`)),
    ];
    const tables = [
      ...(await db.$raw.unsafe(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'rollback_probe')`,
      )),
    ];

    expect(history).toHaveLength(1);
    expect(tables.map((row) => row.name)).toEqual(["users"]);

    await db.$raw.close();
    await writeFile(
      join(folder, "up.sql"),
      `SELECT 1;
`,
    );

    expect(await applyMigrations(config)).toEqual([
      "99999999999999999_bad_sql",
    ]);
  });

  test("rejects apply when schema.json is invalid JSON or not a snapshot", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const folder = join(project.migrationsDir, "20240101000000000_bad_header");

    await mkdir(folder);
    await writeFile(join(folder, "up.sql"), "SELECT 1;\n");
    await writeFile(join(folder, "schema.json"), "{nope}\n");

    await expect(applyMigrations(config)).rejects.toThrow("Invalid Migration");

    await writeFile(join(folder, "schema.json"), "{}\n");

    await expect(applyMigrations(config)).rejects.toThrow(
      "Invalid Migration 20240101000000000_bad_header schema.json: missing tables",
    );
  });

  test("rejects apply when history order does not match file order", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const first = join(project.migrationsDir, "20240101000000000_first");
    const second = join(project.migrationsDir, "20240102000000000_second");
    const inserted = join(project.migrationsDir, "20240101500000000_inserted");
    const schemaJson = `${JSON.stringify({ tables: {} }, null, 2)}\n`;

    await mkdir(first);
    await mkdir(second);
    await writeFile(join(first, "up.sql"), `SELECT 1;\n`);

    await writeFile(join(first, "schema.json"), schemaJson);
    await writeFile(join(second, "up.sql"), `SELECT 1;\n`);

    await writeFile(join(second, "schema.json"), schemaJson);
    await applyMigrations(config);

    await mkdir(inserted);
    await writeFile(join(inserted, "up.sql"), `SELECT 1;\n`);

    await writeFile(join(inserted, "schema.json"), schemaJson);

    await expect(applyMigrations(config)).rejects.toThrow(
      "does not match files",
    );
  });

  test("ignores non-directory entries in the migrations folder", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);

    await writeFile(join(project.migrationsDir, "README.md"), "# migrations\n");
    await createMigration({ name: "first", config });

    expect(await applyMigrations(config)).toHaveLength(1);
  });

  test("loadConfig accepts a default-exported ORM client", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const root = await mkdtemp(join(tmpdir(), "semola-mig-"));
    dirs.push(root);
    dirs.push(dirname(dbFile));

    await writeFile(
      join(root, "db.ts"),
      `
import { createOrm, defineTable, string, uuid } from ${JSON.stringify(join(import.meta.dir, "../index.ts"))};

const users = defineTable({
  sqlName: "users",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    name: string("name").notNull(),
  },
});

export default createOrm({
  client: new Bun.SQL(${JSON.stringify(dbFile)}, { adapter: "sqlite" }),
  tables: { users },
});
`,
    );
    await writeFile(
      join(root, "semola.config.ts"),
      `
import { defineConfig } from ${JSON.stringify(join(import.meta.dir, "../../config.ts"))};

export default defineConfig({
  orm: { schema: "./db.ts" },
});
`,
    );
    await mkdir(join(root, "migrations"), { recursive: true });

    const config = await openConfig(root);

    expect(config.db.$config.adapter).toBe("sqlite");
    expect(config.migrationsDir).toBe(join(root, "migrations"));
  });

  test("loadConfig respects a custom migrationsDir", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const root = await mkdtemp(join(tmpdir(), "semola-mig-"));
    dirs.push(root);
    dirs.push(dirname(dbFile));

    await writeFile(
      join(root, "db.ts"),
      `
import { createOrm, defineTable, uuid } from ${JSON.stringify(join(import.meta.dir, "../index.ts"))};

const users = defineTable({
  sqlName: "users",
  columns: {
    id: uuid("id").primaryKey().notNull(),
  },
});

export const db = createOrm({
  client: new Bun.SQL(${JSON.stringify(dbFile)}, { adapter: "sqlite" }),
  tables: { users },
});
`,
    );
    await writeFile(
      join(root, "semola.config.ts"),
      `
import { defineConfig } from ${JSON.stringify(join(import.meta.dir, "../../config.ts"))};

export default defineConfig({
  orm: {
    schema: "./db.ts",
    migrationsDir: "./db/migrations",
  },
});
`,
    );
    await mkdir(join(root, "db", "migrations"), { recursive: true });

    const config = await openConfig(root);

    expect(config.migrationsDir).toBe(join(root, "db", "migrations"));

    const folder = await createMigration({ name: "init", config });

    expect(
      await Bun.file(join(root, "db", "migrations", folder, "up.sql")).exists(),
    ).toBe(true);
  });

  test("loadConfig fails when config has no orm.schema", async () => {
    const root = await mkdtemp(join(tmpdir(), "semola-mig-"));
    dirs.push(root);

    await writeFile(
      join(root, "semola.config.ts"),
      `
import { defineConfig } from ${JSON.stringify(join(import.meta.dir, "../../config.ts"))};

export default defineConfig({});
`,
    );

    await expect(loadConfig(root)).rejects.toThrow();
  });

  test("loadConfig hints at bunx --bun when the schema module needs Bun", async () => {
    const root = await mkdtemp(join(tmpdir(), "semola-mig-"));
    dirs.push(root);

    await writeFile(
      join(root, "db.ts"),
      `throw new ReferenceError("Bun is not defined");\n`,
    );
    await writeFile(
      join(root, "semola.config.ts"),
      `
import { defineConfig } from ${JSON.stringify(join(import.meta.dir, "../../config.ts"))};

export default defineConfig({ orm: { schema: "./db.ts" } });
`,
    );

    await expect(loadConfig(root)).rejects.toThrow("bunx --bun semola");
  });

  test("skips history table DDL once the table exists", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const statements: string[] = [];
    const recording = {
      ...config.db.$raw,
      unsafe: (text: string, params?: unknown[]) => {
        statements.push(text);

        return config.db.$raw.unsafe(text, params);
      },
    };
    const recordingConfig = {
      ...config,
      db: { ...config.db, $raw: recording },
    };

    await applyMigrations(recordingConfig);
    statements.length = 0;
    await applyMigrations(recordingConfig);

    const ddl = statements.filter((text) => text.includes("CREATE TABLE"));

    expect(ddl).toEqual([]);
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

    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(
      fulfilled.every(
        (result) => result.status === "fulfilled" && result.value === folder,
      ),
    ).toBe(true);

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

  test("second create diffs against the last applied schema snapshot", async () => {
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
    const folder = await createMigration({
      name: "add_bio",
      config: nextConfig,
    });
    const up = await Bun.file(
      join(project.migrationsDir, folder, "up.sql"),
    ).text();

    expect(up).toContain('ADD COLUMN "bio"');
    expect(up).not.toContain('CREATE TABLE "users"');
  });

  test("createMigration creates the migrations directory when missing", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const root = await mkdtemp(join(tmpdir(), "semola-mig-"));
    dirs.push(root);
    dirs.push(dirname(dbFile));

    await writeFile(
      join(root, "db.ts"),
      `
import { createOrm, defineTable, uuid } from ${JSON.stringify(join(import.meta.dir, "../index.ts"))};

const users = defineTable({
  sqlName: "users",
  columns: {
    id: uuid("id").primaryKey().notNull(),
  },
});

export const db = createOrm({
  client: new Bun.SQL(${JSON.stringify(dbFile)}, { adapter: "sqlite" }),
  tables: { users },
});
`,
    );
    await writeFile(
      join(root, "semola.config.ts"),
      `
import { defineConfig } from ${JSON.stringify(join(import.meta.dir, "../../config.ts"))};

export default defineConfig({
  orm: {
    schema: "./db.ts",
    migrationsDir: "./migrations",
  },
});
`,
    );

    const config = await openConfig(root);
    const folder = await createMigration({ name: "init", config });

    expect(
      await Bun.file(join(root, "migrations", folder, "up.sql")).exists(),
    ).toBe(true);
  });

  test("normalizes hyphenated migration names to snake_case", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const folder = await createMigration({
      name: "add-user-roles",
      config,
    });

    expect(folder).toMatch(/^\d{17}_add_user_roles$/);
  });

  test("adopting an unmanaged table is not offered as a rename target", async () => {
    const dbFile = join(await mkdtemp(join(tmpdir(), "semola-db-")), "test.db");
    const project = await setupProject(dbFile);
    const config = await openConfig(project.root);
    const legacyColumns = { id: uuid("id").primaryKey().notNull() };
    const withTables = (tables: Record<string, Table>) => {
      return {
        ...config,
        db: { ...config.db, $config: { ...config.db.$config, tables } },
      };
    };

    const first = withTables({
      users: project.users,
      legacy: defineTable({
        sqlName: "legacy",
        columns: legacyColumns,
        managed: false,
      }),
    });

    await createMigration({ name: "first", config: first });
    await applyMigrations(first);

    const [error] = await mightThrow(
      createMigration({
        name: "adopt",
        config: withTables({
          legacy: defineTable({ sqlName: "legacy", columns: legacyColumns }),
        }),
        allowDestructive: true,
      }),
    );

    expect(error?.message).toBeUndefined();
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

    test("applies native enums, arrays, composite keys and skips unmanaged tables", async () => {
      await resetDb();

      const project = await setupProject();
      const config = await openConfig(project.root);

      await createMigration({ name: "first", config });
      await applyMigrations(config);

      const external = defineTable({
        sqlName: "external",
        columns: { id: uuid("id").primaryKey().notNull() },
        managed: false,
      });
      const accountsFor = (plans: readonly string[]) => {
        return defineTable({
          sqlName: "accounts",
          columns: {
            id: integer("id").primaryKey().notNull(),
            plan: enumType("plan", plans, { pgType: "account_plan" }).notNull(),
            history: array(
              enumType("history", plans, { pgType: "account_plan" }),
            ).notNull(),
            tags: array(string("tags")).notNull(),
            bytes: bigint("bytes").notNull(),
            at: date("at", { precision: 3 }).notNull(),
          },
        });
      };
      const links = defineTable({
        sqlName: "links",
        columns: {
          a: uuid("a")
            .notNull()
            .references(() => project.users.columns.id),
          b: uuid("b").notNull(),
        },
        primaryKey: (columns) => [columns.a, columns.b],
      });
      const withTables = (
        tables: Record<string, ReturnType<typeof defineTable>>,
      ) => {
        return {
          ...config,
          db: { ...config.db, $config: { ...config.db.$config, tables } },
        };
      };
      const second = withTables({
        users: project.users,
        accounts: accountsFor(["basic", "pro"]),
        links,
        external,
      });

      await createMigration({ name: "types", config: second });
      await applyMigrations(second);

      const third = withTables({
        users: project.users,
        accounts: accountsFor(["basic", "pro", "team"]),
        links,
        external,
      });

      await createMigration({ name: "add_team", config: third });
      await applyMigrations(third);

      const accounts = accountsFor(["basic", "pro", "team"]);
      const db = createOrm({
        client: new Bun.SQL(url, { adapter: "postgres" }),
        tables: { accounts, links, users: project.users },
      });
      const at = new Date("2025-01-02T03:04:05.678Z");

      await db.users.create({
        data: { id, name: "Ada", email: "ada@example.com" },
      });
      await db.links.create({ data: { a: id, b: id2 } });

      const account = await db.accounts.create({
        data: {
          id: 1,
          plan: "team",
          history: ["basic", "team"],
          tags: ["a"],
          bytes: 5_000_000_000,
          at,
        },
      });
      const [externalTable] = [
        ...(await db.$raw.unsafe("SELECT to_regclass('external') AS name")),
      ];

      expect(account).toEqual({
        id: 1,
        plan: "team",
        history: ["basic", "team"],
        tags: ["a"],
        bytes: 5_000_000_000,
        at,
      });
      expect(await db.links.findUnique({ where: { a: id, b: id2 } })).toEqual({
        a: id,
        b: id2,
      });
      expect(externalTable?.name).toBeNull();

      await db.$raw.close();

      await rollbackMigration(third);
      await rollbackMigration(second);

      const check = new Bun.SQL(url, { adapter: "postgres" });
      const [type] = [
        ...(await check.unsafe("SELECT to_regtype('account_plan') AS name")),
      ];

      expect(type?.name).toBeNull();

      await check.close();
    });

    test("renames a native enum type shared by two tables and keeps rows, foreign keys to unmanaged tables and rollback", async () => {
      await resetDb();

      const project = await setupProject();
      const config = await openConfig(project.root);

      await createMigration({ name: "first", config });
      await applyMigrations(config);

      const seeded = new Bun.SQL(url, { adapter: "postgres" });

      await seeded.unsafe("CREATE TABLE ext (id UUID PRIMARY KEY)");
      await seeded.unsafe(`INSERT INTO ext (id) VALUES ('${id}')`);

      const external = defineTable({
        sqlName: "ext",
        columns: { id: uuid("id").primaryKey().notNull() },
        managed: false,
      });
      const plans = ["basic", "pro"];
      const accountsFor = (pgType: string) => {
        return defineTable({
          sqlName: "accounts",
          columns: {
            id: integer("id").primaryKey().notNull(),
            plan: enumType("plan", plans, { pgType }).notNull(),
            extId: uuid("ext_id").references(() => external.columns.id),
          },
        });
      };
      const auditsFor = (pgType: string) => {
        return defineTable({
          sqlName: "audits",
          columns: {
            id: integer("id").primaryKey().notNull(),
            plans: array(enumType("plans", plans, { pgType })).notNull(),
          },
        });
      };
      const withTables = (
        tables: Record<string, ReturnType<typeof defineTable>>,
      ) => {
        return {
          ...config,
          db: { ...config.db, $config: { ...config.db.$config, tables } },
        };
      };
      const second = withTables({
        users: project.users,
        external,
        accounts: accountsFor("tier"),
        audits: auditsFor("tier"),
      });

      await createMigration({ name: "tiers", config: second });
      await applyMigrations(second);

      await seeded.unsafe(
        `INSERT INTO accounts (id, plan, ext_id) VALUES (1, 'pro', '${id}')`,
      );
      await seeded.unsafe(
        "INSERT INTO audits (id, plans) VALUES (1, ARRAY['basic','pro']::tier[])",
      );

      const [badFk] = await Promise.allSettled([
        seeded.unsafe(
          `INSERT INTO accounts (id, plan, ext_id) VALUES (2, 'pro', '${id2}')`,
        ),
      ]);

      expect(badFk.status).toBe("rejected");

      const third = withTables({
        users: project.users,
        external,
        accounts: accountsFor("level"),
        audits: auditsFor("level"),
      });

      await createMigration({ name: "rename_tier", config: third });
      await applyMigrations(third);

      const [renamed] = [
        ...(await seeded.unsafe(
          "SELECT to_regtype('tier') AS old, to_regtype('level') AS next, (SELECT plan::text FROM accounts WHERE id = 1) AS plan, (SELECT plans::text FROM audits WHERE id = 1) AS plans",
        )),
      ];

      expect(renamed?.old).toBeNull();
      expect(renamed?.next).toBe("level");
      expect(renamed?.plan).toBe("pro");
      expect(renamed?.plans).toBe("{basic,pro}");

      await rollbackMigration(third);

      const [restored] = [
        ...(await seeded.unsafe(
          "SELECT to_regtype('tier') AS old, to_regtype('level') AS next, (SELECT plan::text FROM accounts WHERE id = 1) AS plan",
        )),
      ];

      expect(restored?.old).toBe("tier");
      expect(restored?.next).toBeNull();
      expect(restored?.plan).toBe("pro");

      await seeded.close();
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

    test("concurrent apply does not double-apply the same migration", async () => {
      await resetDb();

      const project = await setupProject();
      const config = await openConfig(project.root);

      await createMigration({ name: "init", config });

      const results = await Promise.allSettled([
        applyMigrations(config),
        applyMigrations(config),
      ]);
      const appliedNames = results.flatMap((result) =>
        result.status === "fulfilled" ? result.value : [],
      );

      expect(results.some((result) => result.status === "fulfilled")).toBe(
        true,
      );
      expect(new Set(appliedNames).size).toBe(appliedNames.length);

      const db = openDb({ users: project.users });
      const history = [
        ...(await db.$raw.unsafe(
          `SELECT name FROM _semola_migrations ORDER BY name`,
        )),
      ];

      expect(history).toHaveLength(1);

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

    for (const driver of postgresDrivers(url).slice(1)) {
      describe(`with ${driver.name}`, () => {
        const openDriverConfig = async (root: string) => {
          const config = await openConfig(root);
          const db = createOrm({
            client: driver.createSql(),
            tables: config.db.$config.tables,
          });
          const driverConfig = { ...config, db };

          openConfigs.push(driverConfig);

          return driverConfig;
        };

        const readNames = async (config: LoadedConfig, text: string) => {
          const rows = await config.db.$raw.unsafe(text);

          return [...rows].map((row) => row.name);
        };

        test("create, apply, and rollback", async () => {
          await resetDb();

          const project = await setupProject();
          const config = await openDriverConfig(project.root);
          const folder = await createMigration({ name: "init", config });

          expect(await applyMigrations(config)).toEqual([folder]);
          expect(await applyMigrations(config)).toEqual([]);

          await config.db.$raw.unsafe(
            "INSERT INTO users (id, name, email) VALUES ($1, $2, $3)",
            [id, "Ada", "ada@example.com"],
          );

          expect(await rollbackMigration(config)).toBe(folder);
          expect(
            await readNames(config, "SELECT name FROM _semola_migrations"),
          ).toEqual([]);
          expect(
            await readNames(
              config,
              "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users'",
            ),
          ).toEqual([]);
        });

        test("failed apply rolls back and leaves history intact", async () => {
          await resetDb();

          const project = await setupProject();
          const config = await openDriverConfig(project.root);

          await createMigration({ name: "first", config });
          await applyMigrations(config);

          const folder = join(
            project.migrationsDir,
            "99999999999999999_bad_sql",
          );
          await mkdir(folder);
          await writeFile(
            join(folder, "up.sql"),
            "CREATE TABLE half_done (id TEXT);\nSELECT * FROM definitely_missing;\n",
          );
          await writeFile(
            join(folder, "schema.json"),
            `${JSON.stringify({ tables: {} })}\n`,
          );

          await expect(applyMigrations(config)).rejects.toThrow();

          expect(
            await readNames(config, "SELECT name FROM _semola_migrations"),
          ).toHaveLength(1);
          expect(
            await readNames(
              config,
              "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'half_done'",
            ),
          ).toEqual([]);

          expect(await config.db.$raw.unsafe("SELECT 1 AS one")).toEqual([
            { one: 1 },
          ]);
        });

        test("concurrent apply does not double-apply the same migration", async () => {
          await resetDb();

          const project = await setupProject();
          const config = await openDriverConfig(project.root);

          await createMigration({ name: "init", config });

          const results = await Promise.allSettled([
            applyMigrations(config),
            applyMigrations(config),
          ]);
          const appliedNames = results.flatMap((result) => {
            if (result.status === "fulfilled") return result.value;

            return [];
          });

          expect(results.some((result) => result.status === "fulfilled")).toBe(
            true,
          );
          expect(appliedNames).toHaveLength(1);
          expect(
            await readNames(config, "SELECT name FROM _semola_migrations"),
          ).toHaveLength(1);
        });
      });
    }
  });
}
