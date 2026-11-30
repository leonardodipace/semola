import { splitStatements } from "../migrations/sql.js";
import { runStatementTransaction } from "./transaction.js";
import type {
  NodeSqliteDatabase,
  SqlClient,
  SqlTransactionFn,
} from "./types.js";

// node:sqlite rejects booleans and undefined as parameters.
const toSqliteParam = (value: unknown) => {
  if (value === true) return 1;
  if (value === false) return 0;
  if (value === undefined) return null;

  return value;
};

const isMultiStatement = (text: string) => {
  if (!text.includes(";")) return false;

  return splitStatements(text).length > 1;
};

export const fromNodeSqlite = (db: NodeSqliteDatabase) => {
  const unsafe = async (text: string, params: unknown[] = []) => {
    // prepare() silently runs only the first statement; exec() runs them all
    // but cannot bind parameters.
    if (params.length === 0) {
      if (isMultiStatement(text)) {
        db.exec(text);

        return [];
      }
    }

    const rows = db.prepare(text).all(...params.map(toSqliteParam));

    // node:sqlite rows have a null prototype; match the other drivers.
    return rows.map((row) => ({ ...row }));
  };

  const client: SqlClient = {
    adapter: "sqlite",
    unsafe,
    begin: <T>(fn: SqlTransactionFn<T>) => {
      return runStatementTransaction(unsafe, "BEGIN IMMEDIATE", fn);
    },
    close: async () => db.close(),
  };

  return client;
};
