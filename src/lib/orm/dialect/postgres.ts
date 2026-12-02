import type { DialectSpec } from "./types.js";

export const POSTGRES_SPEC: DialectSpec = {
  name: "postgres",
  formatPlaceholder: (index) => `$${index}`,
  formatColumnPlaceholder: (placeholder, column) => {
    if (column.type === "json") return `${placeholder}::text::jsonb`;
    if (column.type === "jsonb") return `${placeholder}::text::jsonb`;

    return placeholder;
  },
  returnsJsonAsText: false,
  unlimitedOffsetKeyword: "LIMIT ALL OFFSET",
  jsonObjectFunctionName: "jsonb_build_object",
  jsonArrayAggregateFunctionName: "jsonb_agg",
  emptyJsonArrayLiteral: "'[]'::jsonb",
  formatDistinct: (quotedColumns) => ({
    selectPrefix: `DISTINCT ON (${quotedColumns.join(", ")})`,
    groupBy: "",
    requiresOrderByPrefix: true,
  }),
  begin: (sql, run) => sql.begin(run),
};
