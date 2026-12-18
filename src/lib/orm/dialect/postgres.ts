import type { Column } from "../column/types.js";
import { quoteIdentifier } from "../utils.js";
import type { DialectSpec, SqlValueType } from "./types.js";

// Quoted items may hold escaped quotes or backslashes; bare items run until a comma.
const POSTGRES_ARRAY_ITEM = /"((?:[^"\\]|\\.)*)"|([^,]+)/g;
const POSTGRES_ARRAY_ESCAPE = /\\(.)/g;

const parsePostgresArray = (text: string) => {
  const items: unknown[] = [];

  for (const match of text.slice(1, -1).matchAll(POSTGRES_ARRAY_ITEM)) {
    const [, quoted, bare] = match;

    if (quoted !== undefined) {
      items.push(quoted.replaceAll(POSTGRES_ARRAY_ESCAPE, "$1"));
      continue;
    }

    if (bare === "NULL") {
      items.push(null);
      continue;
    }

    items.push(bare);
  }

  return items;
};

const scalarType = (valueType: SqlValueType) => {
  if (valueType.sqlType) return valueType.sqlType;
  if (valueType.pgType) return quoteIdentifier(valueType.pgType);
  if (valueType.type === "number") return "double precision";
  if (valueType.type === "boolean") return "boolean";

  if (valueType.type === "date") {
    if (valueType.precision === undefined) return "timestamp";

    return `timestamp(${valueType.precision})`;
  }

  return "text";
};

const formatColumnPlaceholder = (
  placeholder: string,
  valueType: SqlValueType,
) => {
  if (valueType.type === "json") return `${placeholder}::text::jsonb`;
  if (valueType.type === "jsonb") return `${placeholder}::text::jsonb`;

  // ARRAY(SELECT ...) turns NULL into '{}', so NULL is checked first.
  if (valueType.element) {
    return `CASE WHEN ${placeholder}::text IS NULL THEN NULL ELSE ARRAY(SELECT value FROM jsonb_array_elements_text(${placeholder}::text::jsonb) WITH ORDINALITY ORDER BY ordinality)::${scalarType(valueType.element)}[] END`;
  }

  if (valueType.pgType) return `${placeholder}::${scalarType(valueType)}`;

  return placeholder;
};

const isDateColumn = (column: Column) => {
  if (column.type === "date") return true;
  if (column.type !== "array") return false;

  return column.element?.type === "date";
};

// pg parses `timestamp` as local time; text keeps UTC semantics the same on every driver.
const readColumn = (columnSql: string, column: Column) => {
  if (isDateColumn(column)) return `${columnSql}::text`;

  return columnSql;
};

export const POSTGRES_SPEC: DialectSpec = {
  name: "postgres",
  readColumn,
  formatPlaceholder: (index) => `$${index}`,
  formatColumnPlaceholder,
  returnsJsonAsText: false,
  parseArray: parsePostgresArray,
  unlimitedOffsetKeyword: "LIMIT ALL OFFSET",
  jsonObjectFunctionName: "jsonb_build_object",
  jsonArrayAggregateFunctionName: "jsonb_agg",
  emptyJsonArrayLiteral: "'[]'::jsonb",
  lateralJsonObjectFunctionName: "json_build_object",
  insensitiveLike: (column, placeholder) => {
    return `${column} ILIKE ${placeholder} ESCAPE '\\'`;
  },
  arrayOperators: {
    has: (column, placeholder) => `${placeholder} = ANY(${column})`,
    hasSome: (column, placeholder) => `${column} && ${placeholder}`,
    hasEvery: (column, placeholder) => `${column} @> ${placeholder}`,
    isEmpty: (column, empty) => {
      if (empty) return `cardinality(${column}) = 0`;

      return `cardinality(${column}) > 0`;
    },
  },
  formatDistinct: (quotedColumns) => ({
    selectPrefix: `DISTINCT ON (${quotedColumns.join(", ")})`,
    groupBy: "",
    requiresOrderByPrefix: true,
  }),
  begin: (sql, run) => sql.begin(run),
};
