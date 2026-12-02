import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import postgres from "postgres";
import { fromBunSql } from "./client/bun-sql.js";
import { fromNodeSqlite } from "./client/node-sqlite.js";
import { fromPg } from "./client/pg.js";
import { fromPostgresJs } from "./client/postgres-js.js";
import type { SqlClient } from "./client/types.js";
import type { Adapter } from "./dialect/types.js";

export const SEMOLA_POSTGRES_URL = process.env.SEMOLA_POSTGRES_URL;

export const PG_ID = "11111111-1111-1111-1111-111111111111";
export const PG_ID_2 = "22222222-2222-2222-2222-222222222222";
export const PG_ID_3 = "33333333-3333-3333-3333-333333333333";

export const resetPostgres = async (url: string) => {
  const sql = new Bun.SQL(url, { adapter: "postgres" });

  await sql.unsafe("DROP SCHEMA public CASCADE");
  await sql.unsafe("CREATE SCHEMA public");
  await sql.close();
};

export type IntegrationAdapter = {
  name: string;
  adapter: Adapter;
  createSql: () => SqlClient;
  beforeEach?: () => Promise<void>;
};

export const sqliteDrivers = (): IntegrationAdapter[] => [
  {
    name: "sqlite (Bun.SQL)",
    adapter: "sqlite",
    createSql: () => fromBunSql(new Bun.SQL(":memory:")),
  },
  {
    name: "sqlite (node:sqlite)",
    adapter: "sqlite",
    createSql: () => fromNodeSqlite(new DatabaseSync(":memory:")),
  },
];

export const postgresDrivers = (url: string): IntegrationAdapter[] => {
  const beforeEach = () => resetPostgres(url);

  return [
    {
      name: "postgres (Bun.SQL)",
      adapter: "postgres",
      createSql: () => fromBunSql(new Bun.SQL(url, { adapter: "postgres" })),
      beforeEach,
    },
    {
      name: "postgres (pg)",
      adapter: "postgres",
      createSql: () => fromPg(new pg.Pool({ connectionString: url })),
      beforeEach,
    },
    {
      name: "postgres (postgres.js)",
      adapter: "postgres",
      createSql: () => fromPostgresJs(postgres(url, { onnotice: () => {} })),
      beforeEach,
    },
  ];
};

export const integrationAdapters = () => {
  if (!SEMOLA_POSTGRES_URL) return sqliteDrivers();

  return [...sqliteDrivers(), ...postgresDrivers(SEMOLA_POSTGRES_URL)];
};
