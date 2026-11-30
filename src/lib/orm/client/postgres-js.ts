import { wrapNativeTransaction } from "./bun-sql.js";
import type { PostgresJsClient, SqlClient, SqlTransactionFn } from "./types.js";

export const fromPostgresJs = (sql: PostgresJsClient) => {
  const begin = async <T>(fn: SqlTransactionFn<T>) => {
    const result = await sql.begin((tx) => {
      return fn(wrapNativeTransaction(tx));
    });

    return result as T;
  };

  const client: SqlClient = {
    adapter: "postgres",
    unsafe: async (text, params) => [...(await sql.unsafe(text, params))],
    begin,
    close: () => sql.end(),
  };

  return client;
};
