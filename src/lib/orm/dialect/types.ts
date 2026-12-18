import type {
  SqlClient,
  SqlExecutor,
  SqlTransaction,
} from "../client/types.js";
import type {
  ArrayElement,
  Column,
  ColumnSqlType,
  ColumnType,
} from "../column/types.js";
import type {
  AggregateOptions,
  AggregateResult,
  CountOptions,
  CreateManyOptions,
  CreateOptions,
  CreateResult,
  DeleteManyOptions,
  DeleteOptions,
  DeleteResult,
  FindFirstOptions,
  FindFirstResult,
  FindManyOptions,
  FindManyResult,
  FindUniqueOptions,
  FindUniqueResult,
  GroupByOptions,
  GroupByResult,
  ManyToMany,
  QueryScope,
  Relation,
  TableInclude,
  TableRelations,
  TableRow,
  TableSelect,
  TableWhere,
  UpdateManyOptions,
  UpdateOptions,
  UpdateResult,
  UpsertOptions,
} from "../orm/types.js";
import type { Table } from "../table/types.js";

export type Adapter = "sqlite" | "postgres";

// The type facts a placeholder cast needs. Columns and array elements both fit.
export type SqlValueType = {
  type: ColumnType;
  sqlType?: ColumnSqlType;
  precision?: number;
  pgType?: string;
  element?: ArrayElement;
};

export type NextPlaceholder = (valueType?: SqlValueType) => string;

export type DistinctClause = {
  // Inserted after SELECT, e.g. `DISTINCT ON ("title")`. Empty when unused.
  selectPrefix: string;
  // GROUP BY column list when the dialect keys distinct that way. Empty otherwise.
  groupBy: string;
  // Postgres DISTINCT ON requires orderBy to start with the distinct columns.
  requiresOrderByPrefix: boolean;
};

export type DialectTransactionFn<TResult> = (
  tx: SqlTransaction,
) => Promise<TResult>;

export type DialectBegin = <TResult>(
  sql: SqlClient,
  run: DialectTransactionFn<TResult>,
) => Promise<TResult>;

export type ArrayOperatorSql = {
  has: (column: string, placeholder: string) => string;
  hasSome: (column: string, placeholder: string) => string;
  hasEvery: (column: string, placeholder: string) => string;
  isEmpty: (column: string, empty: boolean) => string;
};

export type DialectSpec = {
  name: Adapter;
  // SQLite: ignores index, returns `?`. Postgres: returns `$${index}`.
  formatPlaceholder: (index: number) => string;
  // Wraps a selected column. Postgres reads dates as text so every driver parses them as UTC.
  readColumn: (columnSql: string, column: Column) => string;
  // Postgres casts JSON, array and native enum params so drivers do not guess their type.
  formatColumnPlaceholder?: (
    placeholder: string,
    valueType: SqlValueType,
  ) => string;
  // SQLite returns JSON columns as text; Postgres drivers decode them.
  returnsJsonAsText: boolean;
  parseArray: (text: string) => unknown[];
  // Pagination for skip without take. SQLite: `LIMIT -1 OFFSET`. Postgres: `LIMIT ALL OFFSET`.
  // The builder appends the placeholder itself.
  unlimitedOffsetKeyword: string;
  // Builds a JSON object from key/value args inside include subqueries.
  // SQLite: `json_object`. Postgres: `jsonb_build_object`.
  jsonObjectFunctionName: string;
  // Aggregates per-row JSON objects into a JSON array for to-many includes.
  // SQLite: `json_group_array`. Postgres: `jsonb_agg`.
  jsonArrayAggregateFunctionName: string;
  // COALESCE fallback when a to-many subquery returns no rows.
  // SQLite: `'[]'`. Postgres: `'[]'::jsonb`.
  emptyJsonArrayLiteral: string;
  // Set to join single-row includes with LEFT JOIN LATERAL; json is cheaper to build than jsonb.
  lateralJsonObjectFunctionName?: string;
  // Case-insensitive LIKE. The value is already LIKE-escaped.
  insensitiveLike: (column: string, placeholder: string) => string;
  arrayOperators: ArrayOperatorSql;
  // Postgres: DISTINCT ON (columns). SQLite: GROUP BY columns.
  formatDistinct: (quotedColumns: string[]) => DistinctClause;
  prepareConnection?: (sql: SqlExecutor) => Promise<unknown>;
  begin: DialectBegin;
};

export type SqlFragment = {
  sql: string;
  params: unknown[];
};

export type LogicalWhereKey = "$and" | "$not" | "$or";

export type LogicalWhereJoinKey = Exclude<LogicalWhereKey, "$not">;

export type LogicalSqlOperator = "AND" | "NOT" | "OR";

export type LogicalJoinOperator = Exclude<LogicalSqlOperator, "NOT">;

export type LogicalNotOperator = Extract<LogicalSqlOperator, "NOT">;

export type CollectedLogicalWhere =
  | { nestedClauses: string[]; nestedParams: unknown[] }
  | string;

export type IncludeDescriptor = {
  name: string;
  type: "hasMany" | "hasOne";
  table: Table;
  nested?: IncludeDescriptor[];
};

export type IncludeClause = {
  sql: string;
  joins: string[];
  params: unknown[];
  descriptors: IncludeDescriptor[];
};

export type HasManyCandidate = {
  fk: Column;
  source: { sqlName: string };
};

export type HasOneCandidate = {
  localForeignKey: Column;
  target: { sqlName: string };
};

export type ManyToManyLink = {
  through: Table;
  fromColumn: Column;
  toColumn: Column;
  sourceColumn: Column;
  targetColumn: Column;
};

export type RelationQueryOptions = {
  where?: Record<string, unknown>;
  orderBy?: Record<string, unknown>;
  take?: number;
  skip?: number;
  select?: Record<string, boolean>;
  include?: TableInclude;
};

export type RelationSubqueryResult = {
  sql: string;
  joins: string[];
  params: unknown[];
  descriptor: IncludeDescriptor;
};

export type ReturningQuery = {
  statement: string;
  params: unknown[];
  includeDescriptors: IncludeDescriptor[];
};

export type Row = Record<string, unknown>;

export type HasOneWriteInput = { connect?: Row; disconnect?: true };

export type HasManyWriteInput = {
  connect?: Row[];
  disconnect?: Row[];
  set?: Row[];
};

export type RelationWriteOptions<T extends Table, R extends TableRelations> = {
  data: object;
  select?: TableSelect<T>;
  include?: TableInclude<R>;
};

export type ParseIncludeRowsInput = {
  table: Table;
  rows: Array<Record<string, unknown>>;
  descriptors: IncludeDescriptor[];
};

export type SchemaMaps = {
  tableRelationsMap: Map<Table, TableRelations>;
  omitMap: Map<Table, ReadonlySet<string>>;
};

export type CreateDialectInput<T extends Table, R extends TableRelations> = {
  spec: DialectSpec;
  table: T;
  relations: R;
  tableRelationsMap?: Map<Table, TableRelations>;
  omitMap?: Map<Table, ReadonlySet<string>>;
};

export type GetDialectInput<T extends Table, R extends TableRelations> = {
  adapter: Adapter;
  table: T;
  relations: R;
  tableRelationsMap?: Map<Table, TableRelations>;
  omitMap?: Map<Table, ReadonlySet<string>>;
};

export type BuildSetClausesInput<T extends Table> = {
  nextPlaceholder: NextPlaceholder;
  table: T;
  data: Record<string, unknown>;
};

export type BuildWhereClauseInput<
  T extends Table,
  R extends TableRelations = Record<never, never>,
> = {
  spec: DialectSpec;
  nextPlaceholder: NextPlaceholder;
  table: T;
  where?: TableWhere<T, R>;
  relations?: R;
  tableRelationsMap?: Map<Table, TableRelations>;
  scope?: QueryScope;
  parentAlias?: string;
  // Prefixes column names, e.g. in an upsert's DO UPDATE WHERE.
  columnQualifier?: string;
  depth?: number;
};

export type RelationFilterKey = "every" | "none" | "some" | "is" | "isNot";

export type ParsedRelationFilter = {
  key: RelationFilterKey;
  where: TableWhere<Table> | null;
};

export type ManyToManyLinkInput = {
  spec: DialectSpec;
  nextPlaceholder: NextPlaceholder;
  tableRelationsMap?: Map<Table, TableRelations>;
  scope?: QueryScope;
  sourceTable: Table;
  relation: ManyToMany<Table>;
  relationAlias: string;
  parentAlias: string;
  depth: number;
  params: unknown[];
};

export type RelationFilterInput = {
  relation: Relation;
  relationName: string;
  parentAlias: string;
  key: RelationFilterKey;
  where: TableWhere<Table> | null;
};

export type ResolveHasOneForeignKeyColumnInput = {
  sourceTable: Table;
  relationTable: Table;
  relationForeignKey: string;
};

export type IncludeContext = SchemaMaps & {
  spec: DialectSpec;
  nextPlaceholder: NextPlaceholder;
  scope?: QueryScope;
};

export type BuildIncludeClauseInput<
  T extends Table,
  R extends TableRelations,
> = {
  spec: DialectSpec;
  nextPlaceholder: NextPlaceholder;
  table: T;
  parentAlias: string;
  relations: R;
  tableRelationsMap: Map<Table, TableRelations>;
  omitMap?: Map<Table, ReadonlySet<string>>;
  scope?: QueryScope;
  include?: TableInclude<R>;
  // Allows LEFT JOINs for single-row includes (SELECT statements only).
  allowJoins?: boolean;
};

export type BuildRelationInput = {
  context: IncludeContext;
  parentTable: Table;
  parentAlias: string;
  relation: Relation;
  relationName: string;
  includeValue: unknown;
  depth: number;
  position: number;
  allowJoins: boolean;
};

export type BuildColumnsInput<T extends Table> = {
  table: T;
  select?: TableSelect<T>;
  omitted?: ReadonlySet<string>;
  qualifier?: string;
  spec: DialectSpec;
};

export type BuildSelectStatementInput = {
  tableName: string;
  columns: string;
  where: string;
  orderBy: string;
  pagination: string;
  distinctPrefix?: string;
  groupBy?: string;
};

export type QueryBuilderInput<T extends Table, R extends TableRelations> = {
  spec: DialectSpec;
  table: T;
  relations: R;
  tableRelationsMap?: Map<Table, TableRelations>;
  omitMap?: Map<Table, ReadonlySet<string>>;
};

export type QueryBuilderSelectInput<
  T extends Table,
  R extends TableRelations,
> = {
  where?: TableWhere<T, R>;
  select?: TableSelect<T>;
  include?: TableInclude<R>;
  allowJoins: boolean;
};

export type QueryBuilderReturningInput<
  T extends Table,
  R extends TableRelations,
> = {
  where: TableWhere<T, R>;
  select?: TableSelect<T>;
  include?: TableInclude<R>;
};

export type AggregateField = {
  operation: "_count" | "_sum" | "_avg" | "_min" | "_max";
  key: string;
  alias: string;
  column?: Column;
};

export type AggregateQuery = ReturningQuery & {
  fields: AggregateField[];
  by: string[];
};

export type CoerceRelationItemsInput = {
  value: unknown;
  table: Table;
  nested: IncludeDescriptor[];
};

export type CoerceRowInput = {
  row: Record<string, unknown>;
  table: Table;
  descriptors: IncludeDescriptor[];
};

export type ValueCoercer = (value: unknown) => unknown;

export type ColumnCoercion = [key: string, coerce: ValueCoercer];

export type Dialect<
  T extends Table = Table,
  TRelations extends TableRelations = TableRelations,
> = {
  name: Adapter;
  findMany<const TOptions extends FindManyOptions<T, TRelations>>(
    sql: SqlExecutor,
    options?: TOptions,
    scope?: QueryScope,
  ): Promise<Array<FindManyResult<T, TRelations, TOptions>>>;

  findFirst<const TOptions extends FindFirstOptions<T, TRelations>>(
    sql: SqlExecutor,
    options?: TOptions,
    scope?: QueryScope,
  ): Promise<FindFirstResult<T, TRelations, TOptions>>;

  findUnique<const TOptions extends FindUniqueOptions<T, TRelations>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ): Promise<FindUniqueResult<T, TRelations, TOptions>>;

  count(
    sql: SqlExecutor,
    options?: CountOptions<T, TRelations>,
    scope?: QueryScope,
  ): Promise<number>;

  aggregate<const TOptions extends AggregateOptions<T, TRelations>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ): Promise<AggregateResult<T, TOptions>>;

  groupBy<const TOptions extends GroupByOptions<T, TRelations>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ): Promise<Array<GroupByResult<T, TOptions>>>;

  create<const TOptions extends CreateOptions<T, TRelations>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ): Promise<CreateResult<T, TRelations, TOptions>>;

  createMany(
    sql: SqlExecutor,
    options: CreateManyOptions<T>,
  ): Promise<Array<TableRow<T>>>;

  upsert<const TOptions extends UpsertOptions<T, TRelations>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ): Promise<CreateResult<T, TRelations, TOptions>>;

  update<const TOptions extends UpdateOptions<T, TRelations>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ): Promise<UpdateResult<T, TRelations, TOptions>>;

  updateMany(
    sql: SqlExecutor,
    options: UpdateManyOptions<T, TRelations>,
    scope?: QueryScope,
  ): Promise<Array<TableRow<T>>>;

  delete<const TOptions extends DeleteOptions<T, TRelations>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ): Promise<DeleteResult<T, TRelations, TOptions>>;

  deleteMany(
    sql: SqlExecutor,
    options: DeleteManyOptions<T, TRelations>,
    scope?: QueryScope,
  ): Promise<Array<TableRow<T>>>;
};

export type RelationListInput = {
  context: IncludeContext;
  table: Table;
  parentAlias: string;
  relations: TableRelations;
  include?: TableInclude;
  depth: number;
  allowJoins: boolean;
};

export type RelationEntry = RelationSubqueryResult & { name: string };

export type RelationParts = {
  relationTable: Table;
  relationAlias: string;
  options: RelationQueryOptions;
  jsonObject: string;
  nested: RelationEntry[];
};

export type JsonObjectInput = {
  context: IncludeContext;
  alias: string;
  table: Table;
  nested: RelationEntry[];
  select?: Record<string, boolean>;
  functionName: string;
};
