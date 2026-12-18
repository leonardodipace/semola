---
title: ORM
description: Semola ORM - typed tables, queries, and migrations for SQLite and Postgres on Bun and Node
---

Define tables once, then use typed create, find, update, and delete helpers. Semola supports SQLite and Postgres on Bun and Node 22.18+, through the database client you already use.

## Clients

`createOrm` takes a database client and infers the adapter from it. `Bun.SQL` works as-is. Other clients go through an adapter from `semola/orm`.

| Client | Runtime | Package | Pass as |
| --- | --- | --- | --- |
| Bun SQL (SQLite or Postgres) | Bun | built in | `new Bun.SQL(url)` |
| `node:sqlite` | Node, Bun | built in | `fromNodeSqlite(new DatabaseSync(path))` |
| node-postgres | any | `pg` | `fromPg(new pg.Pool(...))` |
| postgres.js | any | `postgres` | `fromPostgresJs(postgres(url))` |

Semola has no dependency on these packages. Adapters only rely on the client's shape.

```typescript
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import postgres from "postgres";
import { createOrm, fromNodeSqlite, fromPg, fromPostgresJs } from "semola/orm";

createOrm({ client: new Bun.SQL("file:./dev.db"), tables });
createOrm({ client: fromNodeSqlite(new DatabaseSync("./dev.db")), tables });
createOrm({ client: fromPg(new pg.Pool({ connectionString: url })), tables });
createOrm({ client: fromPostgresJs(postgres(url)), tables });
```

- Bun infers the SQLite adapter from `:memory:`, `file:`, and `sqlite://` URLs. A bare path such as `./dev.db` is read as Postgres, so pass `new Bun.SQL(path, { adapter: "sqlite" })`.
- Passing an unwrapped client (a `pg.Pool` or a postgres.js `sql`) throws an `OrmError` that names the adapters.
- Connection pooling belongs to your client: set pool size and timeouts where you construct `Bun.SQL`, `pg.Pool`, or `postgres()`.
- Semola `date` columns are Postgres `TIMESTAMP` (no time zone), read as UTC on every client. `$raw` queries return what the client returns: `pg` parses `TIMESTAMP` in the process time zone unless you run with `TZ=UTC` or register a parser for type 1114.
- Postgres `json` and `jsonb` columns store real JSON with every client, so `->`, `->>`, and `jsonb_typeof` work on ORM-written rows.

## Quick start

Use a persistent database. Migrations reuse the schema module's client, so a `:memory:` database does not survive from `create` to `apply`.

### 1. Define a table and client

```typescript
// src/db.ts
import { createOrm, defineTable, string, uuid } from "semola/orm";

export const users = defineTable({
  sqlName: "users",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    name: string("name").notNull(),
    email: string("email").notNull().unique(),
  },
});

export const db = createOrm({
  client: new Bun.SQL("file:./dev.db"),
  tables: { users },
});
```

`defineTable()` describes row types and the database schema. `createOrm()` creates a typed client, but does not create the physical table.

### 2. Initialize the database

```typescript
// semola.config.ts
import { defineConfig } from "semola";

export default defineConfig({
  orm: {
    schema: "./src/db.ts",
  },
});
```

```sh
bunx --bun semola orm migrations create "initialize_database"
bunx --bun semola orm migrations apply
```

On Node, the schema module must use a Node client, for example `client: fromNodeSqlite(new DatabaseSync("./dev.db"))` instead of `new Bun.SQL(...)`. Then run `npx semola orm migrations ...`.

Review generated SQL before applying. For later schema changes, edit the table definitions and run both commands again.

### 3. Use the typed client

```typescript
import { db } from "./db.js";

await db.users.create({
  data: {
    id: "u1",
    name: "Ada",
    email: "ada@example.com",
  },
});

const user = await db.users.findFirst({
  where: { email: "ada@example.com" },
});
```

## Tables and columns

Columns start nullable. Chain modifiers to tighten them.

```typescript
const users = defineTable({
  sqlName: "users",
  columns: {
    id: uuid("id").primaryKey().default(() => crypto.randomUUID()),
    email: string("email").notNull().unique(),
    role: string("role").notNull().dbDefault("member"),
    createdAt: date("created_at")
      .notNull()
      .dbDefault("CURRENT_TIMESTAMP", { as: "sql" }),
  },
});
```

### Types

| Builder | JS type |
| --- | --- |
| `string` | `string` |
| `number` | `number` |
| `integer`, `bigint` | `number` (Postgres `INTEGER` / `BIGINT`; values past `Number.MAX_SAFE_INTEGER` lose precision) |
| `boolean` | `boolean` |
| `uuid` | `string` |
| `date` | `Date` |
| `json`, `jsonb` | `unknown` (pass a generic to narrow) |
| `enumType` | union of the listed strings |
| `array(element)` | array of the element's type |

```typescript
const plans = ["basic", "pro"] as const;

const accounts = defineTable({
  sqlName: "accounts",
  columns: {
    id: integer("id").primaryKey(),
    createdAt: date("created_at", { precision: 3 }).notNull(),
    plan: enumType("plan", plans, { pgType: "account_plan" }).notNull(),
    history: array(enumType("history", plans, { pgType: "account_plan" })),
    tags: array(string("tags")).notNull(),
  },
});
```

- `date(name, { precision })` maps to `TIMESTAMP(precision)` on Postgres. Timestamps without a time zone are read and written as UTC at every level, including included relations and aggregates, on every client. On Postgres, Semola selects date columns as text so the `pg` client does not parse them in local time; this expects the default ISO `DateStyle`.
- `enumType(name, values, { pgType })` uses a native Postgres enum type instead of `TEXT` with a `CHECK`. SQLite keeps `TEXT` with a `CHECK`.
- `array(element)` takes another column builder for the element type. Postgres stores a native array (`TEXT[]`, `UUID[]`, `"account_plan"[]`). SQLite stores JSON text. Array columns take `.default(fn)` or `.dbDefault(sql, { as: "sql" })`.

### Modifiers

| Method | Meaning |
| --- | --- |
| `.primaryKey()` | Primary key (also not-null) |
| `.notNull()` | Required |
| `.nullable()` | Optional |
| `.unique()` | Unique constraint |
| `.default(fn)` | App fills the value on `create()` |
| `.onUpdate(fn)` | App fills the value when `update()` / `updateMany()` / `upsert()` writes at least one column, unless `data` sets it |
| `.dbDefault(value)` | SQL literal default (`"user"`, `0`, `true`) |
| `.dbDefault(sql, { as: "sql" })` | Raw SQL default (`now()`, `gen_random_uuid()`) |
| `.references(() => col)` | Foreign key |

`.references()` targets must be tables passed to `createOrm({ tables })`.

| | `.default(fn)` | `.dbDefault(...)` |
| --- | --- | --- |
| Who fills it | App, on `create()` | Database |
| Omitted insert | Runs `fn` | Uses the SQL default (not `null`) |

Use `.dbDefault()` when adding a `NOT NULL` column. `{ as: "sql" }` is for SQL expressions such as functions and `CURRENT_TIMESTAMP` (a single expression only). An auto-incrementing Postgres key uses an existing sequence (migrations do not create sequences): `integer("id").primaryKey().dbDefault("nextval('users_id_seq')", { as: "sql" })`.

### Composite keys and unmanaged tables

`primaryKey` declares a composite primary key. Key columns must be `.notNull()`, and a `.unique()` column cannot be part of a wider key (it is a key on its own). `findUnique`, `update`, `delete`, and `upsert` then accept a where with every key column. Several column-level `.primaryKey()` columns form the same composite key, so a where on only one of them is rejected. Tables with a composite key have no `cursor` pagination. The key's columns follow the order they are declared in `columns`.

```typescript
const roleToUser = defineTable({
  sqlName: "_RoleToUser",
  columns: {
    roleId: uuid("A").notNull().references(() => roles.columns.id),
    userId: uuid("B").notNull().references(() => users.columns.id),
  },
  primaryKey: (columns) => [columns.roleId, columns.userId],
});

await db.roleToUser.delete({ where: { roleId, userId } });
```

`managed: false` keeps a table queryable while migrations never create, change, or drop it, and managed tables may reference it. Use it for tables another tool owns. Switching a table to `managed: false`, or back, generates no DDL for it. Rolling back the migration that created a table still drops it, even if the table is now `managed: false`.

### Relations

```typescript
const posts = defineTable({
  sqlName: "posts",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    title: string("title").notNull(),
    authorId: uuid("authorId")
      .notNull()
      .references(() => users.columns.id),
  },
});

const db = createOrm({
  client: new Bun.SQL("file:./dev.db"),
  tables: { users, posts },
  relations: {
    users: {
      posts: many(() => posts),
    },
    posts: {
      author: one("authorId", () => users),
    },
  },
});
```

`one(foreignKeyColumn, () => table)` uses the source table's FK column name. `many(() => table)` is the reverse side.

`manyToMany` links two tables through a join table. `from` is the join column pointing at the source table, `to` the one pointing at the target. Join columns without `.references()` point at the table's primary key.

```typescript
relations: {
  users: {
    roles: manyToMany(() => roles, {
      through: () => roleToUser,
      from: "userId",
      to: "roleId",
    }),
  },
},
```

`include: { roles: true }` returns `Role[]`, and `where: { roles: { some: { name: "Admin" } } }` filters through the join table in the same statement.

### Checks

Define custom `CHECK` constraints on the table config. Column-level rules (`.primaryKey()`, `.unique()`, `.references()`, `enumType`) stay on columns.

```typescript
import {
  check,
  date,
  defineTable,
  number,
  uuid,
} from "semola/orm";

const posts = defineTable({
  sqlName: "posts",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    age: number("age"),
    startedAt: date("started_at").notNull(),
    endedAt: date("ended_at").nullable(),
  },
  checks: (columns) => [
    check("posts_age_check").on(columns.age).where("age > 21"),
    check("posts_dates_check")
      .on(columns.startedAt, columns.endedAt)
      .where("started_at < ended_at"),
  ],
});
```

`checks` is optional. Check names are required and must be unique on each table (the same name on different tables is allowed). On Postgres, constraint names are unique per schema, so reusing a name across tables fails at migrate time. Use `.on(columns...)` to declare which columns the check depends on (for migrations when columns are dropped). `.where("...")` takes the raw SQL inside `CHECK (...)`.

### Indexes

Define secondary indexes on the table config. Column `.unique()` emits a `UNIQUE` constraint on the column. `uniqueIndex()` emits a `CREATE UNIQUE INDEX` (useful for composite uniqueness).

```typescript
import {
  date,
  defineTable,
  index,
  string,
  uniqueIndex,
  uuid,
} from "semola/orm";

const posts = defineTable({
  sqlName: "posts",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    authorId: uuid("author_id").notNull(),
    slug: string("slug").notNull(),
    createdAt: date("created_at").notNull(),
    deletedAt: date("deleted_at").nullable(),
  },
  indexes: (columns) => [
    index("posts_author_created_idx").on(columns.authorId, columns.createdAt),
    uniqueIndex("posts_slug_idx").on(columns.slug),
    index("posts_active_author_idx")
      .on(columns.authorId)
      .where("deleted_at IS NULL"),
  ],
});
```

`indexes` is optional. Index names are required and must be unique across the schema. Partial indexes use `.where("...")` with a raw SQL expression.

## Queries

```typescript
await db.users.create({
  data: {
    id: "u1",
    name: "Ada",
    email: "ada@example.com",
  },
});

const user = await db.users.findFirst({
  where: { email: "ada@example.com" },
});

const page = await db.posts.findMany({
  where: { authorId: "u1" },
  orderBy: { title: "asc" },
  take: 20,
  skip: 0,
  include: { author: true },
});

const nextPage = await db.posts.findMany({
  take: 20,
  skip: 1,
  cursor: { id: "p20" },
  orderBy: { id: "asc" },
});

const previousPage = await db.posts.findMany({
  take: -20,
  skip: 1,
  cursor: { id: "p20" },
  orderBy: { id: "asc" },
});

const titles = await db.posts.findMany({
  distinct: ["title"],
  select: { title: true },
});

await db.users.update({
  where: { id: "u1" },
  data: { name: "Augusta" },
});

await db.posts.deleteMany({
  where: { authorId: "u1" },
});
```

| Option | Meaning |
| --- | --- |
| `where` | Column operators, plus `$and` / `$or` / `$not`. Relation filters (below) |
| `select` | Fields to return |
| `distinct` | Deduplicate by these columns (Postgres: `DISTINCT ON`, SQLite: `GROUP BY`). On Postgres, `orderBy` must start with the same columns when set |
| `include` | Related rows |
| `cursor` | Position marker on a unique column or single-column primary key (a column of a composite key is not unique on its own). Cursor row included unless `skip: 1`. Negative `take` pages backward |
| `take` / `skip` | Limit and offset. Negative `take` reverses direction |
| `$skipHooks` | Skip hooks for this call |

| Method | Meaning |
| --- | --- |
| `findMany` / `findFirst` / `findUnique` | Read |
| `count` / `aggregate` / `groupBy` | Count and summarize |
| `create` / `createMany` | Insert |
| `upsert` | Insert or update by unique key |
| `update` / `updateMany` | Patch |
| `delete` / `deleteMany` | Remove |

Every read runs as one SQL statement, includes and relation filters included. On Postgres, single-row includes (`one()`) are `LEFT JOIN LATERAL` lookups on the already limited rows. To-many includes are subqueries.

### Where operators

| Operator | Columns | Meaning |
| --- | --- | --- |
| `equals`, `in`, `notIn` | all | Match values (`equals: null` is `IS NULL`) |
| `not` | all | A value, `null` (`IS NOT NULL`), or nested operators to negate |
| `lt`, `lte`, `gt`, `gte`, `between` | number, date, string | Ranges |
| `contains`, `startsWith`, `endsWith` | string | `LIKE` with escaping |
| `mode: "insensitive"` | string | Case-insensitive `equals` / `contains` / `startsWith` / `endsWith`, also under `not` (`ILIKE` on Postgres, `lower()` on SQLite, which folds ASCII only; SQLite `LIKE` is already ASCII case-insensitive). Other operators with it throw |
| `has`, `hasSome`, `hasEvery`, `isEmpty` | array | Element tests; a NULL array matches neither `isEmpty: true` nor `isEmpty: false` |

`not` and `$not` follow SQL: a row whose column is `NULL` does not match `{ not: "x" }` or `{ $not: { name: "x" } }`. `every` counts a related row whose condition is `NULL` as failing, and `none` counts it as not matching.

Relation filters nest to any depth and work inside `$and` / `$or` / `$not` and inside an include's `where`:

| Relation | Filters |
| --- | --- |
| `one()` | `is`, `isNot` (a where, or `null` for "no related row") |
| `many()`, `manyToMany()` | `some`, `every`, `none` |

```typescript
const computers = await db.computers.findMany({
  where: {
    user: { is: { roles: { some: { name: "Admin" } } } },
    tags: { has: "laptop" },
    name: { contains: "mac", mode: "insensitive" },
  },
});
```

### Count, aggregate, groupBy, upsert

```typescript
const admins = await db.users.count({
  where: { roles: { some: { name: "Admin" } } },
});

const stats = await db.users.aggregate({
  where: { orgId },
  _count: true,
  _sum: { visits: true },
  _min: { createdAt: true },
  _max: { name: true },
});
// { _count: number, _sum: { visits: number | null }, _min: { createdAt: Date | null }, _max: { name: string | null } }

const byOrg = await db.users.groupBy({
  by: ["orgId"],
  _count: true,
  orderBy: { orgId: "asc" },
});
// Array<{ orgId: string, _count: number }>

const user = await db.users.upsert({
  where: { email: "ada@example.com" },
  create: { /* full row */ },
  update: { name: "Ada" },
});
```

`_count` also takes `{ column: true }` (non-null values) or `{ _all: true }`. `_avg` is available for number columns. `groupBy` takes `where`, `orderBy` (on `by` columns, checked at runtime), `take`, and `skip`.

`upsert` is one `INSERT ... ON CONFLICT (...) DO UPDATE ... RETURNING` statement. The conflict target is the unique key in `where`, so `create` must carry the same key values; a mismatch throws.

### Connect and disconnect

`create` and `update` accept `connect` / `disconnect` under a relation key in `data`. Records are matched by unique key.

```typescript
await db.posts.create({
  data: { id: "p1", title: "Hello", author: { connect: { id: "u1" } } },
});

await db.users.update({
  where: { id: "u1" },
  data: { posts: { connect: [{ id: "p2" }], disconnect: [{ id: "p3" }] } },
  include: { posts: true },
});
```

| Relation | `connect` | `disconnect` | `set` |
| --- | --- | --- | --- |
| `one()` | One unique where | `true` (sets the FK to `null`) | |
| `many()` | Array of unique wheres | Array of unique wheres (sets their FK to `null`) | |
| `manyToMany()` | Array of unique wheres (adds join rows) | Array of unique wheres (removes join rows) | Array of unique wheres (replaces all join rows) |

The whole write runs in one transaction (a savepoint inside `$transaction`). A missing record throws and rolls everything back.

## Scoped clients

`$scope` adds a where per table, built from a context value, to every query of a scoped client. Use it for row-level access rules.

```typescript
const forOrg = db.$scope({
  computers: (ctx: { orgId: string }) => ({ organizationId: ctx.orgId }),
  users: (ctx: { orgId: string }) => ({ organizationId: ctx.orgId }),
});

const scoped = forOrg({ orgId: session.orgId });

await scoped.computers.findMany(); // only this org's computers
await scoped.$transaction(async (tx) => tx.users.count());
```

The rule's where is ANDed into `findMany` / `findFirst` / `findUnique`, `count`, `aggregate`, `groupBy`, `update` / `updateMany`, `delete` / `deleteMany`, the update side of `upsert`, relation filters, and included relations. An `update` or `delete` on a row outside the scope throws `Record not found`, and an `upsert` that conflicts with such a row throws `conflicts with a row its where or scope excludes`. A many-to-many `set` replaces only links to targets the scope can see.

The scope picks which rows a query reads or changes; it does not check written values. `create`, `createMany`, `update` `data`, and `upsert` `create` can write a row outside the scope. The exception is a `create` or `update` with relation writes, which reads the row back through the scope and throws if it falls outside.

Rules run once, when `forOrg(ctx)` builds the scoped client, so later changes to `ctx` do not move it. A rule must return a where object with no `undefined` values; anything else throws, so a missing context field never widens access. A scoped client has no `$raw`, in transactions too.

## Omitted columns

`omit` hides columns from every result, includes too. Selecting the column opts back in. Queries can still name an omitted column in `where`, `orderBy`, `groupBy` `by`, and aggregates.

```typescript
const db = createOrm({
  client,
  tables: { users },
  omit: { users: { password: true } },
});

const user = await db.users.findUnique({ where: { id } }); // no password
const login = await db.users.findUnique({
  where: { email },
  select: { id: true, password: true },
});
```

## Transactions and raw SQL

```typescript
await db.$transaction(async (tx) => {
  await tx.users.create({ data: { /* ... */ } });
  await tx.posts.create({ data: { /* ... */ } });
});

const rows = await db.$raw.unsafe("SELECT * FROM users WHERE id = ?", ["u1"]);

await db.$ping();
await db.$raw.close();
```

`$raw` is a `SqlClient`, the same small contract on every client:

- `unsafe(text, params?)` runs SQL and resolves to plain row objects. Placeholders follow the database: `?` for SQLite, `$1` for Postgres.
- `begin(fn)` runs `fn` in a transaction. SQLite transactions start with `BEGIN IMMEDIATE`. Prefer `$transaction`: on SQLite it queues overlapping transactions per client, while concurrent `$raw.begin` calls on `node:sqlite` reject.
- `close()` closes the underlying client.

SQLite clients use one connection, so a root-client query issued while a `$transaction` is open runs inside that transaction and is rolled back with it. Make writes that overlap a transaction through `tx`.

Inside `$transaction`, `tx.$raw` is a `SqlTransaction` with `unsafe` and `savepoint(fn)`. Implement `SqlClient` yourself to plug in another driver. Prefer migrations for schema changes.

On `pg` and `node:sqlite`, Semola issues `BEGIN`, `COMMIT`, and `SAVEPOINT` itself (`pg` on one checked-out pool connection). If `ROLLBACK` fails, the transaction rejects with `SqlRollbackError` and the `pg` connection is dropped from the pool.

`$ping()` is a public client method. It runs `SELECT 1` and rejects if the database is unreachable.

## Hooks

Before-hooks may return patched options. After-hooks and read hooks receive context only. Column-specific work belongs on `hooks.tables.<name>`. `upsert`, `count`, `aggregate`, and `groupBy` run no hooks. After-hook results are the returned rows, so a global omit removes those columns there too, even though bulk after-hooks are typed with full rows.

```typescript
const db = createOrm({
  client: new Bun.SQL("file:./dev.db"),
  tables: { users },
  hooks: {
    tables: {
      users: {
        beforeCreate(ctx) {
          return {
            data: {
              ...ctx.options.data,
              name: ctx.options.data.name.trim(),
            },
          };
        },
        afterCreate(ctx) {
          if (ctx.result) {
            console.log("created", ctx.result.id);
          }
        },
      },
    },
  },
});
```

## Migrations

`createOrm()` never changes the physical database schema. Generate SQL with the CLI, then apply with the CLI or the programmatic API. Both share the same history table, migration lock, and `up.sql` checksum checks.

### Configuration

```typescript
import { defineConfig } from "semola";

export default defineConfig({
  orm: {
    schema: "./src/db.ts",
    migrationsDir: "migrations", // optional, default "migrations"
  },
});
```

`schema` must export a `createOrm()` client (default or named). Run commands from the directory that contains `semola.config.ts`.

### Commands

```sh
npx semola orm migrations create "add_user_roles"
npx semola orm migrations apply
npx semola orm migrations rollback
```

The CLI runs on Node 22.18+, which loads `semola.config.ts` and the schema module with built-in type stripping. Node does not rewrite `.js` import specifiers to `.ts`, so relative imports inside the schema module must name the `.ts` file (`import { users } from "./tables.ts"`), which needs `allowImportingTsExtensions` in your tsconfig. If the schema module builds a `Bun.SQL` client, run the CLI on Bun with `bunx --bun semola ...`. The CLI closes the schema module's client when the command finishes.

### Programmatic apply

```typescript
import { applyMigrations, loadConfig } from "semola/orm";

const config = await loadConfig();
const applied = await applyMigrations(config);
```

`loadConfig(cwd?)` reads `semola.config.ts` and the schema module (same as the CLI). Or pass your own client and migrations directory:

```typescript
import { applyMigrations } from "semola/orm";
import { db } from "./db.js";

await applyMigrations({ migrationsDir: "./migrations", db });
```

Migrations run on `db.$raw` and leave it open. On SQLite they turn `foreign_keys` off and set `busy_timeout` while running, then restore the previous values. Apply migrations before the app starts serving queries on the same client.

- Apply pending migrations before creating another one.
- `create` fails when nothing changed.
- Review `up.sql` / `down.sql` before `apply`, especially drop, `NOT NULL`, and enum `CHECK` warnings.
- Ambiguous drop+add asks rename (keep data) vs create new. Leftover drops still need destructive confirmation. Non-TTY create fails on ambiguous renames.
- Destructive drops ask for confirmation in a TTY; non-TTY create fails.
- Rollback rejects an empty or comment-only `down.sql`.
- Do not hand-edit applied migration files; keep folders in order. Apply stores an `up.sql` checksum and rejects drift.

Each migration folder looks like:

```text
migrations/
  20260817090000000_add_user_roles/
    up.sql
    down.sql
    schema.json
```

Native enum types (`enumType(..., { pgType })`) get `CREATE TYPE` before the tables that use them, `ALTER TYPE ... ADD VALUE` (in the declared position) when values are added, and `DROP TYPE` after the last column using them is gone. Postgres cannot remove a value from an enum type, so removed values stay in the database, and reordering existing values generates no SQL. A value added by a migration cannot be used in that same migration, so a column default on it fails to generate; use it from a later migration. Tables defined with `managed: false` never appear in migrations, and migrations never create or drop an enum type they use.

Migrations do not generate foreign-key `ON DELETE` / `ON UPDATE` actions, `CONCURRENTLY`, custom Postgres `USING` expressions, or expression indexes.

## Examples

### Find with include

```typescript
const post = await db.posts.findFirst({
  where: { id: "p1" },
  include: { author: true },
});

console.log(post?.author?.email);
```

### Compound where

```typescript
const active = await db.users.findMany({
  where: {
    $and: [{ name: { startsWith: "A" } }, { email: { contains: "@" } }],
  },
  orderBy: { name: "asc" },
  take: 10,
});
```

### Transaction rollback

Throwing inside `$transaction()` rolls back every write made through the transaction client.

```typescript
await db.$transaction(async (tx) => {
  await tx.users.create({
    data: { id: "u2", name: "Grace", email: "grace@example.com" },
  });

  throw new Error("abort");
});
```

On SQLite, overlapping `$transaction` calls (and nested relation writes that open a transaction) are queued per client so only one writer runs at a time. Nested `$transaction` calls from the root client inside an active transaction still fail.

## Reference

### `createOrm` options

| Option | Meaning |
| --- | --- |
| `client` | `Bun.SQL`, or a client wrapped with `fromNodeSqlite`, `fromPg`, or `fromPostgresJs` |
| `tables` | Map of `defineTable` results |
| `relations` | Optional `one` / `many` / `manyToMany` map |
| `hooks` | Global and per-table lifecycle hooks |
| `omit` | Columns to leave out of every result, per table |

### Client

| Member | Meaning |
| --- | --- |
| `db.<table>` | Typed table client |
| `db.$raw` | `SqlClient`: `unsafe`, `begin`, `close` |
| `db.$transaction(cb)` | Run work in a transaction |
| `db.$scope(rules)` | Returns `(context) => scoped client` |
| `db.$config` | Adapter and tables |
| `db.$ping()` | Health check (`SELECT 1`) |

### Migrations API

| Export | Meaning |
| --- | --- |
| `loadConfig(cwd?)` | Load `semola.config.ts` and schema into a `LoadedConfig` |
| `applyMigrations(config)` | Apply pending migrations (history, lock, checksum) |
| `MigrationError` | Thrown on migration failures |
| `LoadedConfig` | `{ migrationsDir, db }` where `db` is a `createOrm()` client |
