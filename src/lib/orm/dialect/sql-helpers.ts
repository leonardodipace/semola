import type { Column } from "../column/types.js";
import type { Table } from "../table/types.js";
import { quoteIdentifier } from "../utils.js";
import type { BuildSetClausesInput, NextPlaceholder } from "./types.js";

export const serializeParam = (value: unknown) => {
  if (value instanceof Date) return value.toISOString();

  return value;
};

const JSON_ENCODED_TYPES = new Set(["json", "jsonb", "array"]);

// _min and _max return a column value; the other aggregates return numbers.
export const COLUMN_VALUE_AGGREGATES = new Set(["_min", "_max"]);

export const serializeColumnValue = (column: Column, value: unknown) => {
  if (!JSON_ENCODED_TYPES.has(column.type)) return serializeParam(value);
  if (value === null) return value;
  if (value === undefined) return null;

  return JSON.stringify(value);
};

export const bindCreateValue = (
  column: Column,
  provided: unknown,
  nextPlaceholder: NextPlaceholder,
  params: unknown[],
) => {
  if (provided !== undefined) {
    params.push(serializeColumnValue(column, provided));
    return nextPlaceholder(column);
  }

  if (column._meta.default) {
    params.push(serializeColumnValue(column, column._meta.default()));
    return nextPlaceholder(column);
  }

  if (column._meta.dbDefault !== undefined) {
    return column._meta.dbDefault;
  }

  params.push(serializeColumnValue(column, null));

  return nextPlaceholder(column);
};

export const columnKey = (table: Table, column: object) => {
  const entry = Object.entries(table.columns).find(([, candidate]) => {
    return candidate === column;
  });

  if (!entry) {
    throw new Error(`Unknown column on table ${table.sqlName}`);
  }

  return entry[0];
};

// Several column-level .primaryKey() columns form one composite key, as migrations render them.
export const keyColumnsOf = (table: Table) => {
  if (table.primaryKey) return [...table.primaryKey];

  return Object.entries(table.columns)
    .filter(([, column]) => column._meta.isPrimaryKey)
    .map(([key]) => key);
};

export const primaryKeysOf = (table: Table) => {
  const keys = keyColumnsOf(table);

  if (!keys.length) {
    throw new Error(`Table ${table.sqlName} has no primary key`);
  }

  return keys;
};

export const isUniqueKeyColumn = (table: Table, key: string) => {
  const column = table.columns[key];

  if (!column) return false;
  if (column._meta.isUnique) return true;

  const [onlyKey, ...rest] = keyColumnsOf(table);

  if (rest.length) return false;

  return onlyKey === key;
};

const hasCompositeKey = (table: Table, where: Record<string, unknown>) => {
  const keys = keyColumnsOf(table);

  if (keys.length < 2) return false;

  return keys.every((key) => {
    if (where[key] === undefined) return false;

    return where[key] !== null;
  });
};

export const validateFindUniqueWhere = (
  table: Table,
  where: Record<string, unknown>,
) => {
  const entries = Object.entries(where).filter(
    ([, value]) => value !== undefined,
  );

  if (!entries.length) {
    throw new Error("findUnique requires at least one where key");
  }

  const uniqueKeys: string[] = [];

  for (const [key, value] of entries) {
    if (!table.columns[key]) {
      throw new Error(`Unknown where key ${key} on table ${table.sqlName}`);
    }

    if (!isUniqueKeyColumn(table, key)) continue;

    if (value === null) {
      throw new Error(
        `findUnique where key "${key}" must be non-null on table ${table.sqlName}`,
      );
    }

    uniqueKeys.push(key);
  }

  if (hasCompositeKey(table, where)) {
    return keyColumnsOf(table);
  }

  const [uniqueKey] = uniqueKeys;

  if (!uniqueKey) {
    throw new Error(
      "findUnique where must include at least one unique or primary key column",
    );
  }

  return [uniqueKey];
};

export const parseCursor = (table: Table, cursor: Record<string, unknown>) => {
  const entries = Object.entries(cursor).filter(
    ([, value]) => value !== undefined,
  );
  const entry = entries[0];

  if (entries.length !== 1) {
    throw new Error("cursor requires exactly one unique or primary key column");
  }

  if (!entry) {
    throw new Error("cursor requires exactly one unique or primary key column");
  }

  const [key, value] = entry;
  const column = table.columns[key];

  if (!column) {
    throw new Error(`Unknown cursor key "${key}" on table ${table.sqlName}`);
  }

  if (!isUniqueKeyColumn(table, key)) {
    throw new Error(
      `cursor key "${key}" must be a unique or primary key column on table ${table.sqlName}`,
    );
  }

  if (value === null) {
    throw new Error(
      `cursor key "${key}" must be non-null on table ${table.sqlName}`,
    );
  }

  return { key, value, column };
};

export const resolveFindManyPagination = (input: {
  table: Table;
  cursor?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc" | undefined>;
  take?: number;
  nextPlaceholder: NextPlaceholder;
}) => {
  const reverse = input.take !== undefined && input.take < 0;
  const take = input.take === undefined ? undefined : Math.abs(input.take);
  let orderBy: Record<string, "asc" | "desc"> | undefined;

  if (input.orderBy) {
    orderBy = {};

    for (const [key, direction] of Object.entries(input.orderBy)) {
      if (direction === undefined) continue;

      orderBy[key] = direction;
    }
  }

  let cursorSql = "";
  const cursorParams: unknown[] = [];

  if (input.cursor) {
    const { key, value, column } = parseCursor(input.table, input.cursor);

    if (!orderBy) {
      orderBy = { [key]: "asc" };
    }

    const direction = orderBy[key];

    if (direction === undefined) {
      throw new Error(
        `orderBy must include cursor key "${key}" on table ${input.table.sqlName}`,
      );
    }

    const orderKeys = Object.keys(orderBy);

    if (orderKeys.length !== 1) {
      throw new Error(
        `cursor pagination requires a single-column orderBy on table ${input.table.sqlName}`,
      );
    }

    if (orderKeys[0] !== key) {
      throw new Error(
        `orderBy must start with cursor key "${key}" on table ${input.table.sqlName}`,
      );
    }

    const op = !reverse === (direction === "asc") ? ">=" : "<=";

    cursorSql = `${quoteIdentifier(column.sqlName)} ${op} ${input.nextPlaceholder(column)}`;
    cursorParams.push(serializeColumnValue(column, value));
  }

  if (!orderBy) {
    if (reverse) {
      orderBy = {};

      for (const key of primaryKeysOf(input.table)) {
        orderBy[key] = "asc";
      }
    }
  }

  if (reverse) {
    if (orderBy) {
      const flipped: Record<string, "asc" | "desc"> = {};

      for (const [key, direction] of Object.entries(orderBy)) {
        if (direction === "desc") {
          flipped[key] = "asc";
          continue;
        }

        flipped[key] = "desc";
      }

      orderBy = flipped;
    }
  }

  return { take, orderBy, cursorSql, cursorParams };
};

export const buildSetClauses = <T extends Table>(
  input: BuildSetClausesInput<T>,
) => {
  const { nextPlaceholder, table, data } = input;
  const setClauses: string[] = [];
  const params: unknown[] = [];

  for (const [jsKey, value] of Object.entries(data)) {
    if (value === undefined) continue;

    const column = table.columns[jsKey];

    if (!column) {
      throw new Error(`Unknown data key "${jsKey}" on table ${table.sqlName}`);
    }

    setClauses.push(
      `${quoteIdentifier(column.sqlName)} = ${nextPlaceholder(column)}`,
    );
    params.push(serializeColumnValue(column, value));
  }

  if (!setClauses.length) return { setClauses, params };

  for (const [jsKey, column] of Object.entries(table.columns)) {
    if (!column._meta.onUpdate) continue;
    if (data[jsKey] !== undefined) continue;

    setClauses.push(
      `${quoteIdentifier(column.sqlName)} = ${nextPlaceholder(column)}`,
    );
    params.push(serializeColumnValue(column, column._meta.onUpdate()));
  }

  return { setClauses, params };
};
