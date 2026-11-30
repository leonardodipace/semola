import { mightThrow } from "../../errors/index.js";
import { SqlRollbackError } from "../errors.js";
import { runStatementTransaction } from "./transaction.js";
import type {
  PgPool,
  PgQueryResult,
  SqlClient,
  SqlTransactionFn,
} from "./types.js";

// Multi-statement text resolves to an array of results without `rows`.
const rowsOf = (result: PgQueryResult) => result.rows ?? [];

export const fromPg = (pool: PgPool) => {
  const begin = async <T>(fn: SqlTransactionFn<T>) => {
    const connection = await pool.connect();

    const query = async (text: string, params?: unknown[]) => {
      return rowsOf(await connection.query(text, params));
    };

    const [error, result] = await mightThrow(
      runStatementTransaction(query, "BEGIN", fn),
    );

    if (error) {
      // A failed ROLLBACK leaves the connection unusable; drop it from the pool.
      connection.release(error instanceof SqlRollbackError);
      throw error;
    }

    connection.release();

    return result as T;
  };

  const client: SqlClient = {
    adapter: "postgres",
    unsafe: async (text, params) => rowsOf(await pool.query(text, params)),
    begin,
    close: () => pool.end(),
  };

  return client;
};
