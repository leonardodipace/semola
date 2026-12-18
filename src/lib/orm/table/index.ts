import type { Check, CheckInput } from "../checks/types.js";
import type { Column } from "../column/types.js";
import { OrmError } from "../errors.js";
import type { Index, IndexInput } from "../indexes/types.js";
import type {
  ColumnKeys,
  DefinedTable,
  DefineTableConfig,
  NotNullColumnKey,
} from "./types.js";

const finalizeIndex = (value: IndexInput) => {
  const index: Index = {
    sqlName: value.sqlName,
    columns: value.columns,
    unique: value.unique,
  };

  if (typeof value.where === "string") {
    index.where = value.where;
  }

  return index;
};

const finalizeCheck = (value: CheckInput) => {
  if (!("expression" in value)) {
    throw new OrmError(`Check ${value.sqlName} requires .where(sql)`);
  }

  return {
    sqlName: value.sqlName,
    columns: value.columns,
    expression: value.expression,
  } satisfies Check;
};

const columnKeysOf = <TColumns extends Record<string, Column>>(
  columns: TColumns,
) => {
  const keys: Record<string, string> = {};

  for (const key of Object.keys(columns)) {
    keys[key] = key;
  }

  return keys as ColumnKeys<TColumns>;
};

const assertCompositePrimaryKey = (
  sqlName: string,
  columns: Record<string, Column>,
  primaryKey: readonly string[],
) => {
  if (!primaryKey.length) {
    throw new OrmError(`Table ${sqlName} primaryKey needs at least one column`);
  }

  for (const key of primaryKey) {
    const meta = columns[key]?._meta;

    if (!meta) {
      throw new OrmError(
        `Table ${sqlName} primaryKey column ${key} is not a column`,
      );
    }

    if (meta.isNullable) {
      throw new OrmError(
        `Table ${sqlName} primaryKey column ${key} needs .notNull()`,
      );
    }

    // A unique member already identifies the row, so the wider key adds nothing.
    if (meta.isUnique) {
      if (primaryKey.length > 1) {
        throw new OrmError(
          `Table ${sqlName} primaryKey column ${key} is .unique(); make it the only key column`,
        );
      }
    }
  }

  for (const column of Object.values(columns)) {
    if (column._meta.isPrimaryKey) {
      throw new OrmError(
        `Table ${sqlName} sets primaryKey and column ${column.sqlName}.primaryKey(); use one`,
      );
    }
  }
};

export const defineTable = <
  const TName extends string,
  const TColumns extends Record<string, Column>,
  const TPrimaryKey extends readonly NotNullColumnKey<TColumns>[] = [],
>(
  config: DefineTableConfig<TName, TColumns, TPrimaryKey>,
) => {
  const table: DefinedTable<TName, TColumns, TPrimaryKey> = {
    sqlName: config.sqlName,
    columns: config.columns,
  };

  if (config.primaryKey) {
    const primaryKey = config.primaryKey(columnKeysOf(config.columns));

    assertCompositePrimaryKey(config.sqlName, config.columns, primaryKey);
    table.primaryKey = primaryKey;
  }

  if (config.managed === false) {
    table.managed = false;
  }

  if (config.indexes) {
    table.indexes = config.indexes(config.columns).map(finalizeIndex);
  }

  if (config.checks) {
    table.checks = config.checks(config.columns).map(finalizeCheck);
  }

  return table;
};
