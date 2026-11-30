import { mightThrow } from "../../errors/index.js";
import { SqlRollbackError } from "../errors.js";
import type { SqlQuery, SqlTransaction, SqlTransactionFn } from "./types.js";

// Throws the original error, or SqlRollbackError when ROLLBACK itself fails
// (the connection is then in an unknown state).
const rollbackAndThrow = async (
  query: SqlQuery,
  rollbackStatement: string,
  error: Error,
) => {
  const [rollbackError] = await mightThrow(query(rollbackStatement));

  if (rollbackError) {
    throw new SqlRollbackError(
      `Rollback failed after "${error.message}": ${rollbackError.message}`,
    );
  }

  throw error;
};

// For drivers without native transactions: issues BEGIN / SAVEPOINT statements
// on one connection.
const createStatementTransaction = (query: SqlQuery) => {
  let savepointCount = 0;

  const tx: SqlTransaction = {
    unsafe: query,
    savepoint: async <T>(fn: SqlTransactionFn<T>) => {
      savepointCount++;

      const name = `semola_sp_${savepointCount}`;

      await query(`SAVEPOINT ${name}`);

      const [error, result] = await mightThrow(fn(tx));

      if (error) {
        await rollbackAndThrow(query, `ROLLBACK TO SAVEPOINT ${name}`, error);
      }

      await query(`RELEASE SAVEPOINT ${name}`);

      return result as T;
    },
  };

  return tx;
};

export const runStatementTransaction = async <T>(
  query: SqlQuery,
  beginStatement: string,
  fn: SqlTransactionFn<T>,
) => {
  await query(beginStatement);

  const [error, result] = await mightThrow(
    fn(createStatementTransaction(query)),
  );

  if (error) {
    await rollbackAndThrow(query, "ROLLBACK", error);
  }

  const [commitError] = await mightThrow(query("COMMIT"));

  if (commitError) {
    await rollbackAndThrow(query, "ROLLBACK", commitError);
  }

  return result as T;
};
