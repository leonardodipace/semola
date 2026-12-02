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

// One wrapper per Bun.SQL so the sqlite nested-begin guard sees shared connections.
const wrappedClients = new WeakMap<BunSqlClient, SqlClient>();

export const fromBunSql = (sql: BunSqlClient) => {
  const cached = wrappedClients.get(sql);

  if (cached) return cached;

  const adapter = readBunAdapter(sql);

  const begin = async <T>(fn: SqlTransactionFn<T>) => {
    const run = (tx: unknown) => fn(wrapNativeTransaction(tx));

    // IMMEDIATE avoids deadlocks when two connections upgrade read locks.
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

  wrappedClients.set(sql, client);

  return client;
};
