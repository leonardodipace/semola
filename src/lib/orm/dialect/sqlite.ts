import { AsyncLocalStorage } from "node:async_hooks";
import { mightThrowSync } from "../../errors/index.js";
import type { SqlClient, SqlExecutor } from "../client/types.js";
import type { DialectSpec, DialectTransactionFn } from "./types.js";

const sqliteForeignKeysOn = new WeakMap<SqlExecutor, Promise<unknown>>();

const enableSqliteForeignKeys = (sql: SqlExecutor) => {
  const pending = sqliteForeignKeysOn.get(sql);

  if (pending) return pending;

  const next = sql.unsafe("PRAGMA foreign_keys = ON");
  sqliteForeignKeysOn.set(sql, next);

  return next;
};

const sqliteBeginTail = new WeakMap<SqlClient, Promise<unknown>>();
const sqliteActiveToken = new WeakMap<SqlClient, object>();
const sqliteBeginContext = new AsyncLocalStorage<Map<SqlClient, object>>();

const isNestedInActiveBegin = (sql: SqlClient) => {
  const store = sqliteBeginContext.getStore();

  if (!store) return false;

  const activeToken = sqliteActiveToken.get(sql);

  if (!activeToken) return false;

  return store.get(sql) === activeToken;
};

export const beginSqlite = <TResult>(
  sql: SqlClient,
  run: DialectTransactionFn<TResult>,
) => {
  if (isNestedInActiveBegin(sql)) {
    // Bun.SQL nested begin hangs instead of rejecting; fail fast instead.
    return Promise.reject(
      new Error("cannot start a transaction within a transaction"),
    );
  }

  const previous = sqliteBeginTail.get(sql) ?? Promise.resolve();

  const start = async () => {
    const token = {};
    sqliteActiveToken.set(sql, token);

    const nextActive = new Map(sqliteBeginContext.getStore());
    nextActive.set(sql, token);

    try {
      return await sqliteBeginContext.run(nextActive, () => sql.begin(run));
    } finally {
      if (sqliteActiveToken.get(sql) === token) {
        sqliteActiveToken.delete(sql);
      }
    }
  };

  const next = previous.then(start, start);

  sqliteBeginTail.set(
    sql,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );

  return next;
};

// EXISTS is never NULL, so NULL and non-JSON cells stay unknown, as on Postgres, instead of failing.
const whenJsonArray = (column: string, sql: string) => {
  return `CASE WHEN json_valid(${column}) THEN ${sql} END`;
};

export const SQLITE_SPEC: DialectSpec = {
  name: "sqlite",
  readColumn: (columnSql) => columnSql,
  formatPlaceholder: () => "?",
  returnsJsonAsText: true,
  // Like JSON columns, a cell that is not JSON (legacy data) comes back as is.
  parseArray: (text) => {
    const [error, parsed] = mightThrowSync(() => JSON.parse(text));

    if (error) return text;

    return parsed;
  },
  unlimitedOffsetKeyword: "LIMIT -1 OFFSET",
  jsonObjectFunctionName: "json_object",
  jsonArrayAggregateFunctionName: "json_group_array",
  emptyJsonArrayLiteral: "'[]'",
  insensitiveLike: (column, placeholder) => {
    return `lower(${column}) LIKE lower(${placeholder}) ESCAPE '\\'`;
  },
  arrayOperators: {
    has: (column, placeholder) => {
      return whenJsonArray(
        column,
        `EXISTS (SELECT 1 FROM json_each(${column}) WHERE value = ${placeholder})`,
      );
    },
    hasSome: (column, placeholder) => {
      return whenJsonArray(
        column,
        `EXISTS (SELECT 1 FROM json_each(${column}) WHERE value IN (SELECT value FROM json_each(${placeholder})))`,
      );
    },
    hasEvery: (column, placeholder) => {
      return whenJsonArray(
        column,
        `NOT EXISTS (SELECT 1 FROM json_each(${placeholder}) AS wanted WHERE NOT EXISTS (SELECT 1 FROM json_each(${column}) AS stored WHERE stored.value IS wanted.value))`,
      );
    },
    isEmpty: (column, empty) => {
      if (empty) {
        return whenJsonArray(column, `json_array_length(${column}) = 0`);
      }

      return whenJsonArray(column, `json_array_length(${column}) > 0`);
    },
  },
  formatDistinct: (quotedColumns) => ({
    selectPrefix: "",
    groupBy: quotedColumns.join(", "),
    requiresOrderByPrefix: false,
  }),
  prepareConnection: enableSqliteForeignKeys,
  begin: async (sql, run) => {
    await enableSqliteForeignKeys(sql);

    return beginSqlite(sql, run);
  },
};
