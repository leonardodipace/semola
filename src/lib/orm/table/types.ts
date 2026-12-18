import type { Check, CheckInput } from "../checks/types.js";
import type { Column } from "../column/types.js";
import type { Index, IndexInput } from "../indexes/types.js";

export type Table<
  TColumns extends Record<string, Column> = Record<string, Column>,
> = {
  sqlName: string;
  columns: TColumns;
  primaryKey?: readonly string[];
  managed?: boolean;
  indexes?: Index[];
  checks?: Check[];
};

export type ColumnKeys<TColumns extends Record<string, Column>> = {
  [K in keyof TColumns & string]: K;
};

// Key columns are NOT NULL in the database, so they must be declared .notNull().
export type NotNullColumnKey<TColumns extends Record<string, Column>> = {
  [K in keyof TColumns &
    string]: TColumns[K]["_meta"]["isNullable"] extends true ? never : K;
}[keyof TColumns & string];

export type DefineTableConfig<
  TName extends string,
  TColumns extends Record<string, Column>,
  TPrimaryKey extends readonly NotNullColumnKey<TColumns>[],
> = {
  sqlName: TName;
  columns: TColumns;
  primaryKey?: (columns: ColumnKeys<TColumns>) => TPrimaryKey;
  managed?: boolean;
  indexes?: (columns: TColumns) => IndexInput[];
  checks?: (columns: TColumns) => CheckInput[];
};

export type DefinedTable<
  TName extends string,
  TColumns extends Record<string, Column>,
  TPrimaryKey extends readonly string[],
> = {
  sqlName: TName;
  columns: TColumns;
  primaryKey?: TPrimaryKey;
  managed?: boolean;
  indexes?: Index[];
  checks?: Check[];
};
