import { OrmError } from "../errors.js";
import type {
  BunSqlClient,
  NativeSqlTransaction,
  SqlClient,
  SqlTransaction,
  SqlTransactionFn,
} from "./types.js";

export const UNSUPPORTED_CLIENT_MESSAGE =
  "Unsupported client. Pass Bun.SQL, or wrap with fromPg, fromPostgresJs, or fromNodeSqlite";

// Bun.SQL and postgres.js share this transaction shape.
export const wrapNativeTransaction = (driverTx: unknown) => {
  const tx = driverTx as NativeSqlTransaction;

  const wrapped: SqlTransaction = {
    unsafe: async (text, params) => [...(await tx.unsafe(text, params))],
    savepoint: async <T>(fn: SqlTransactionFn<T>) => {
      const result = await tx.savepoint((inner) => {
        return fn(wrapNativeTransaction(inner));
      });

      return result as T;
    },
  };

  return wrapped;
};

const readBunAdapter = (sql: BunSqlClient) => {
  const adapter = sql.options?.adapter;

  if (adapter === "sqlite") return adapter;
  if (adapter === "postgres") return adapter;

  if (typeof adapter === "string") {
    throw new OrmError(`Unsupported Bun.SQL adapter: ${adapter}`);
  }

  throw new OrmError(UNSUPPORTED_CLIENT_MESSAGE);
};

export const fromBunSql = (sql: BunSqlClient) => {
  const adapter = readBunAdapter(sql);

  const begin = async <T>(fn: SqlTransactionFn<T>) => {
    const run = (tx: unknown) => fn(wrapNativeTransaction(tx));

    // IMMEDIATE takes the write lock up front, so two connections cannot
    // deadlock upgrading a read lock.
    if (adapter === "sqlite") {
      return (await sql.begin("IMMEDIATE", run)) as T;
    }

    return (await sql.begin(run)) as T;
  };

  const client: SqlClient = {
    adapter,
    unsafe: async (text, params) => [...(await sql.unsafe(text, params))],
    begin,
    close: () => sql.close(),
  };

  return client;
};
