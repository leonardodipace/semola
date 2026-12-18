import type {
  AggregateOptions,
  CountOptions,
  CreateManyOptions,
  CreateOptions,
  DeleteManyOptions,
  DeleteOptions,
  FindFirstOptions,
  FindManyOptions,
  FindUniqueOptions,
  GroupByOptions,
  QueryScope,
  TableInclude,
  TableRelations,
  TableSelect,
  TableWhere,
  UpdateManyOptions,
  UpdateOptions,
  UpsertOptions,
} from "../orm/types.js";
import type { Table } from "../table/types.js";
import { quoteIdentifier } from "../utils.js";
import { includeBuilder } from "./include-builder.js";
import { PlaceholderGenerator } from "./placeholder.js";
import { selectClauseBuilder } from "./select-clause.js";
import {
  bindCreateValue,
  buildSetClauses,
  COLUMN_VALUE_AGGREGATES,
  isUniqueKeyColumn,
  resolveFindManyPagination,
  serializeColumnValue,
  validateFindUniqueWhere,
} from "./sql-helpers.js";
import type {
  AggregateField,
  AggregateQuery,
  DialectSpec,
  IncludeClause,
  NextPlaceholder,
  QueryBuilderInput,
  QueryBuilderReturningInput,
  QueryBuilderSelectInput,
  ReturningQuery,
} from "./types.js";
import { WhereBuilder, withScope } from "./where-builder.js";

const AGGREGATE_OPERATIONS = [
  "_count",
  "_sum",
  "_avg",
  "_min",
  "_max",
] as const;

const KNOWN_AGGREGATES = new Set<string>(AGGREGATE_OPERATIONS);
const NUMBER_TYPES: ReadonlySet<string> = new Set(["number"]);
const ORDERED_TYPES: ReadonlySet<string> = new Set([
  "number",
  "string",
  "date",
  "enum",
]);

// The column types each aggregate accepts; COUNT takes any column.
const AGGREGATE_COLUMN_TYPES: Record<string, ReadonlySet<string> | undefined> =
  {
    _sum: NUMBER_TYPES,
    _avg: NUMBER_TYPES,
    _min: ORDERED_TYPES,
    _max: ORDERED_TYPES,
  };

const AGGREGATE_FUNCTIONS = {
  _count: "COUNT",
  _sum: "SUM",
  _avg: "AVG",
  _min: "MIN",
  _max: "MAX",
} as const;

// Base rows are limited in a subquery under the table's own name, so joins never multiply them.
const wrapForJoins = (baseQuery: string, alias: string, joins: string[]) => {
  return `(${baseQuery}) AS ${alias} ${joins.join(" ")}`;
};

export class DialectQueryBuilder<T extends Table, R extends TableRelations> {
  public readonly spec: DialectSpec;
  public readonly table: T;
  public readonly relations: R;
  public readonly tableRelationsMap: Map<Table, TableRelations>;
  public readonly omitMap: Map<Table, ReadonlySet<string>>;
  private readonly tableName: string;
  private readonly defaultColumnsCache = new Map<string, string>();

  public constructor(input: QueryBuilderInput<T, R>) {
    this.spec = input.spec;
    this.table = input.table;
    this.relations = input.relations;
    this.tableRelationsMap = input.tableRelationsMap ?? new Map();
    this.omitMap = input.omitMap ?? new Map();
    this.tableName = quoteIdentifier(input.table.sqlName);
  }

  public buildFindMany(
    options?: FindManyOptions<T, R>,
    scope?: QueryScope,
  ): ReturningQuery {
    const nextPlaceholder = this.placeholders();
    const parts = this.buildSelectIncludeWhere(nextPlaceholder, scope, {
      where: options?.where,
      select: options?.select,
      include: options?.include,
      allowJoins: true,
    });
    const paginationPlan = resolveFindManyPagination({
      table: this.table,
      cursor: options?.cursor,
      orderBy: options?.orderBy,
      take: options?.take,
      nextPlaceholder,
    });
    let whereSql = parts.where.sql;
    const whereParams = [...parts.where.params, ...paginationPlan.cursorParams];

    if (paginationPlan.cursorSql) {
      if (whereSql) {
        whereSql = `${whereSql} AND ${paginationPlan.cursorSql}`;
      } else {
        whereSql = paginationPlan.cursorSql;
      }
    }

    const orderByInput = paginationPlan.orderBy as FindManyOptions<
      T,
      R
    >["orderBy"];
    // Qualified so Postgres sorts by the column, not the ::text output alias of a date.
    const orderBy = selectClauseBuilder.buildOrderBy(
      this.table,
      orderByInput,
      this.tableName,
    );
    const pagination = selectClauseBuilder.buildPagination(
      this.spec,
      nextPlaceholder,
      paginationPlan.take,
      options?.skip,
    );
    const params = [
      ...parts.include.params,
      ...whereParams,
      ...pagination.params,
    ];
    const distinctColumns = selectClauseBuilder.buildDistinct(
      this.table,
      options?.distinct,
      this.tableName,
    );
    const distinctClause = distinctColumns
      ? this.spec.formatDistinct(distinctColumns)
      : undefined;

    if (distinctClause?.requiresOrderByPrefix) {
      if (options?.distinct) {
        selectClauseBuilder.validateDistinctOrderBy(
          options.distinct,
          paginationPlan.orderBy,
        );
      }
    }

    const base = {
      where: whereSql,
      orderBy,
      pagination: pagination.sql,
      distinctPrefix: distinctClause?.selectPrefix || undefined,
      groupBy: distinctClause?.groupBy || undefined,
    };

    if (!parts.include.joins.length) {
      return {
        statement: selectClauseBuilder.buildStatement({
          ...base,
          tableName: this.tableName,
          columns: parts.selectColumns,
        }),
        params,
        includeDescriptors: parts.include.descriptors,
      };
    }

    const baseQuery = selectClauseBuilder.buildStatement({
      ...base,
      tableName: this.tableName,
      columns: "*",
    });
    return {
      statement: selectClauseBuilder.buildStatement({
        tableName: wrapForJoins(baseQuery, this.tableName, parts.include.joins),
        columns: parts.selectColumns,
        where: "",
        orderBy,
        pagination: "",
      }),
      params,
      includeDescriptors: parts.include.descriptors,
    };
  }

  public buildFindFirst(
    options?: FindFirstOptions<T, R>,
    scope?: QueryScope,
  ): ReturningQuery {
    return this.buildFindMany(
      { ...options, take: 1 } as FindManyOptions<T, R>,
      scope,
    );
  }

  public buildFindUnique(
    options: FindUniqueOptions<T, R>,
    scope?: QueryScope,
  ): ReturningQuery {
    validateFindUniqueWhere(this.table, options.where);

    const nextPlaceholder = this.placeholders();
    const parts = this.buildSelectIncludeWhere(nextPlaceholder, scope, {
      where: options.where as TableWhere<T, R>,
      select: options.select,
      include: options.include,
      allowJoins: true,
    });
    const params = [...parts.include.params, ...parts.where.params];
    let tableName = this.tableName;
    let where = parts.where.sql;
    let pagination = "LIMIT 1";

    if (parts.include.joins.length) {
      const baseQuery = selectClauseBuilder.buildStatement({
        tableName,
        columns: "*",
        where,
        orderBy: "",
        pagination,
      });

      tableName = wrapForJoins(baseQuery, this.tableName, parts.include.joins);
      where = "";
      pagination = "";
    }

    return {
      statement: selectClauseBuilder.buildStatement({
        tableName,
        columns: parts.selectColumns,
        where,
        orderBy: "",
        pagination,
      }),
      params,
      includeDescriptors: parts.include.descriptors,
    };
  }

  public buildCount(
    options?: CountOptions<T, R>,
    scope?: QueryScope,
  ): ReturningQuery {
    const where = this.buildWhere(this.placeholders(), options?.where, scope);
    const statement = selectClauseBuilder.buildStatement({
      tableName: this.tableName,
      columns: `COUNT(*) AS ${quoteIdentifier("count")}`,
      where: where.sql,
      orderBy: "",
      pagination: "",
    });

    return { statement, params: where.params, includeDescriptors: [] };
  }

  public buildAggregate(
    options: AggregateOptions<T, R>,
    scope?: QueryScope,
  ): AggregateQuery {
    return this.buildGroupBy({ ...options, by: [] }, scope);
  }

  public buildGroupBy(
    options: GroupByOptions<T, R>,
    scope?: QueryScope,
  ): AggregateQuery {
    const nextPlaceholder = this.placeholders();
    const by = [...options.by];
    const fields = this.aggregateFields(options);
    const groupColumns = by.map((key) => this.columnSqlName(key, "by"));
    const columns = [
      ...by.map((key, index) => {
        const column = this.requireColumn(key, "by");

        // Postgres has no equality operator for json (jsonb has one).
        if (column.type === "json") {
          throw new Error(`groupBy does not apply to json column ${key}`);
        }
        const columnSql = quoteIdentifier(column.sqlName);

        return `${this.spec.readColumn(columnSql, column)} AS "by${index}"`;
      }),
      ...fields.map((field) => this.aggregateColumn(field)),
    ];

    if (!columns.length) {
      throw new Error(
        `aggregate needs at least one of ${AGGREGATE_OPERATIONS.join(", ")} on table ${this.table.sqlName}`,
      );
    }

    const where = this.buildWhere(nextPlaceholder, options.where, scope);

    this.assertGroupByOrder(by, options.orderBy);

    // Qualified, because ORDER BY reads a bare name as an output alias such as by0 first.
    const orderBy = selectClauseBuilder.buildOrderBy(
      this.table,
      options.orderBy,
      this.tableName,
    );
    const pagination = selectClauseBuilder.buildPagination(
      this.spec,
      nextPlaceholder,
      options.take,
      options.skip,
    );
    const statement = selectClauseBuilder.buildStatement({
      tableName: this.tableName,
      columns: columns.join(", "),
      where: where.sql,
      groupBy: groupColumns.join(", ") || undefined,
      orderBy,
      pagination: pagination.sql,
    });

    return {
      statement,
      params: [...where.params, ...pagination.params],
      includeDescriptors: [],
      fields,
      by,
    };
  }

  public buildCreate(
    options: CreateOptions<T, R>,
    scope?: QueryScope,
  ): ReturningQuery {
    const nextPlaceholder = this.placeholders();
    const insert = this.buildInsertValues(nextPlaceholder, options.data);
    const returning = this.buildReturning(nextPlaceholder, scope, options);
    const statement = `INSERT INTO ${this.tableName} (${insert.columns}) VALUES (${insert.values}) RETURNING ${returning.sql}`;

    return {
      statement,
      params: [...insert.params, ...returning.include.params],
      includeDescriptors: returning.include.descriptors,
    };
  }

  public buildUpsert(
    options: UpsertOptions<T, R>,
    scope?: QueryScope,
  ): ReturningQuery {
    const conflictKeys = validateFindUniqueWhere(this.table, options.where);

    const create: Record<string, unknown> = options.create;
    const uniqueWhere: Record<string, unknown> = options.where;

    // ON CONFLICT only matches the where row when create inserts the same keys.
    const uniqueKeys = Object.keys(uniqueWhere).filter((key) => {
      return isUniqueKeyColumn(this.table, key);
    });

    for (const key of new Set([...conflictKeys, ...uniqueKeys])) {
      const column = this.requireColumn(key, "where");
      const created = serializeColumnValue(column, create[key]);

      if (created !== serializeColumnValue(column, uniqueWhere[key])) {
        throw new Error(
          `upsert create.${key} must equal where.${key} on table ${this.table.sqlName}`,
        );
      }
    }

    const nextPlaceholder = this.placeholders();
    const insert = this.buildInsertValues(nextPlaceholder, options.create);
    const set = buildSetClauses({
      nextPlaceholder,
      table: this.table,
      data: options.update,
    });
    const conflictColumns = conflictKeys.map((key) => {
      return this.columnSqlName(key, "where");
    });

    if (!set.setClauses.length) {
      const [firstColumn] = conflictColumns;

      set.setClauses.push(`${firstColumn} = EXCLUDED.${firstColumn}`);
    }

    const where = this.buildWhere(
      nextPlaceholder,
      options.where as TableWhere<T, R>,
      scope,
      this.tableName,
    );
    const returning = this.buildReturning(nextPlaceholder, scope, options);
    let statement = `INSERT INTO ${this.tableName} (${insert.columns}) VALUES (${insert.values}) ON CONFLICT (${conflictColumns.join(", ")}) DO UPDATE SET ${set.setClauses.join(", ")}`;

    if (where.sql) {
      statement = `${statement} WHERE ${where.sql}`;
    }

    return {
      statement: `${statement} RETURNING ${returning.sql}`,
      params: [
        ...insert.params,
        ...set.params,
        ...where.params,
        ...returning.include.params,
      ],
      includeDescriptors: returning.include.descriptors,
    };
  }

  public buildUpdate(
    options: UpdateOptions<T, R>,
    scope?: QueryScope,
  ): ReturningQuery {
    validateFindUniqueWhere(this.table, options.where);

    const nextPlaceholder = this.placeholders();
    const set = buildSetClauses({
      nextPlaceholder,
      table: this.table,
      data: options.data,
    });

    if (!set.setClauses.length) {
      throw new Error("update requires at least one field in data");
    }

    const parts = this.buildWhereIncludeReturning(nextPlaceholder, scope, {
      where: options.where as TableWhere<T, R>,
      select: options.select,
      include: options.include,
    });

    let statement = `UPDATE ${this.tableName} SET ${set.setClauses.join(", ")}`;

    if (parts.where.sql) {
      statement = `${statement} WHERE ${parts.where.sql}`;
    }

    statement = `${statement} RETURNING ${parts.returning}`;
    set.params.push(...parts.where.params, ...parts.include.params);

    return {
      statement,
      params: set.params,
      includeDescriptors: parts.include.descriptors,
    };
  }

  public buildDelete(
    options: DeleteOptions<T, R>,
    scope?: QueryScope,
  ): ReturningQuery {
    validateFindUniqueWhere(this.table, options.where);

    const nextPlaceholder = this.placeholders();
    const parts = this.buildWhereIncludeReturning(nextPlaceholder, scope, {
      where: options.where as TableWhere<T, R>,
      select: options.select,
      include: options.include,
    });

    let statement = `DELETE FROM ${this.tableName}`;

    if (parts.where.sql) {
      statement = `${statement} WHERE ${parts.where.sql}`;
    }

    statement = `${statement} RETURNING ${parts.returning}`;

    return {
      statement,
      params: [...parts.where.params, ...parts.include.params],
      includeDescriptors: parts.include.descriptors,
    };
  }

  public buildCreateMany(options: CreateManyOptions<T>): ReturningQuery {
    const nextPlaceholder = this.placeholders();
    const columnEntries = Object.entries(this.table.columns);
    const sqlNames = columnEntries.map(([, col]) => {
      return quoteIdentifier(col.sqlName);
    });
    const params: unknown[] = [];
    const rowPlaceholders: string[] = [];

    for (const row of options.data) {
      const rowRecord = row as Record<string, unknown>;
      const placeholdersForRow: string[] = [];

      for (const [jsKey, column] of columnEntries) {
        placeholdersForRow.push(
          bindCreateValue(column, rowRecord[jsKey], nextPlaceholder, params),
        );
      }

      rowPlaceholders.push(`(${placeholdersForRow.join(", ")})`);
    }

    const statement = `INSERT INTO ${this.tableName} (${sqlNames.join(", ")}) VALUES ${rowPlaceholders.join(", ")} RETURNING ${this.defaultColumns()}`;

    return { statement, params, includeDescriptors: [] };
  }

  public buildUpdateMany(
    options: UpdateManyOptions<T, R>,
    scope?: QueryScope,
  ): ReturningQuery {
    const nextPlaceholder = this.placeholders();
    const set = buildSetClauses({
      nextPlaceholder,
      table: this.table,
      data: options.data,
    });

    if (!set.setClauses.length) {
      throw new Error("updateMany requires at least one field in data");
    }

    const where = this.buildWhere(nextPlaceholder, options.where, scope);

    let statement = `UPDATE ${this.tableName} SET ${set.setClauses.join(", ")}`;

    if (where.sql) {
      statement = `${statement} WHERE ${where.sql}`;
    }

    set.params.push(...where.params);

    statement = `${statement} RETURNING ${this.defaultColumns()}`;

    return { statement, params: set.params, includeDescriptors: [] };
  }

  public buildDeleteMany(
    options: DeleteManyOptions<T, R>,
    scope?: QueryScope,
  ): ReturningQuery {
    const where = this.buildWhere(this.placeholders(), options.where, scope);

    let statement = `DELETE FROM ${this.tableName}`;

    if (where.sql) {
      statement = `${statement} WHERE ${where.sql}`;
    }

    statement = `${statement} RETURNING ${this.defaultColumns()}`;

    return {
      statement,
      params: where.params,
      includeDescriptors: [],
    };
  }

  private placeholders() {
    return new PlaceholderGenerator(this.spec).asFn();
  }

  private defaultColumns() {
    return this.columnsFor(undefined);
  }

  // Every query without select reads the same column list, so it is built once per qualifier.
  private columnsFor(select: TableSelect<T> | undefined, qualifier?: string) {
    const input = {
      table: this.table,
      select,
      omitted: this.omitMap.get(this.table),
      qualifier,
      spec: this.spec,
    };

    if (select) {
      if (Object.keys(select).length > 0) {
        return selectClauseBuilder.buildColumns(input);
      }
    }

    const cacheKey = qualifier ?? "";
    const cached = this.defaultColumnsCache.get(cacheKey);

    if (cached !== undefined) return cached;

    const columns = selectClauseBuilder.buildColumns(input);

    this.defaultColumnsCache.set(cacheKey, columns);

    return columns;
  }

  private requireColumn(key: string, label: string) {
    const column = this.table.columns[key];

    if (!column) {
      throw new Error(
        `Unknown ${label} key "${key}" on table ${this.table.sqlName}`,
      );
    }

    return column;
  }

  private columnSqlName(key: string, label: string) {
    return quoteIdentifier(this.requireColumn(key, label).sqlName);
  }

  // Only COUNT accepts *; SUM(*), AVG(*), MIN(*) and MAX(*) are not SQL.
  private assertStarAllowed(operation: string) {
    if (operation === "_count") return;

    throw new Error(
      `${operation} needs column names on table ${this.table.sqlName}`,
    );
  }

  private aggregateFields(options: AggregateOptions<T, R>) {
    const fields: AggregateField[] = [];

    for (const key of Object.keys(options)) {
      if (!key.startsWith("_")) continue;
      if (KNOWN_AGGREGATES.has(key)) continue;

      throw new Error(
        `Unknown aggregate ${key} on table ${this.table.sqlName}`,
      );
    }

    for (const operation of AGGREGATE_OPERATIONS) {
      const selection = options[operation];

      if (!selection) continue;

      if (selection === true) {
        this.assertStarAllowed(operation);

        fields.push({ operation, key: "*", alias: `agg${fields.length}` });
        continue;
      }

      const selectedBefore = fields.length;

      for (const [key, selected] of Object.entries(selection)) {
        if (!selected) continue;

        // Positional aliases cannot collide with groupBy columns, whatever they are named.
        const alias = `agg${fields.length}`;

        if (key === "_all") {
          this.assertStarAllowed(operation);
          fields.push({ operation, key, alias });
          continue;
        }

        const column = this.requireColumn(key, operation);

        const allowed = AGGREGATE_COLUMN_TYPES[operation];

        if (allowed) {
          if (!allowed.has(column.type)) {
            throw new Error(
              `${operation} does not apply to ${column.type} column ${key}`,
            );
          }
        }

        fields.push({ operation, key, alias, column });
      }

      if (fields.length === selectedBefore) {
        throw new Error(
          `${operation} needs at least one column on table ${this.table.sqlName}`,
        );
      }
    }

    return fields;
  }

  private aggregateColumn(field: AggregateField) {
    const sqlFunction = AGGREGATE_FUNCTIONS[field.operation];
    const alias = quoteIdentifier(field.alias);

    if (!field.column) {
      return `${sqlFunction}(*) AS ${alias}`;
    }

    let operand = quoteIdentifier(field.column.sqlName);

    if (!COLUMN_VALUE_AGGREGATES.has(field.operation)) {
      return `${sqlFunction}(${operand}) AS ${alias}`;
    }

    // Postgres has no min(uuid) or max(uuid); text compares the same way.
    if (field.column.sqlType === "uuid") operand = `CAST(${operand} AS TEXT)`;

    const aggregate = `${sqlFunction}(${operand})`;

    return `${this.spec.readColumn(aggregate, field.column)} AS ${alias}`;
  }

  private assertGroupByOrder(by: string[], orderBy?: Record<string, unknown>) {
    for (const key of Object.keys(orderBy ?? {})) {
      if (by.includes(key)) continue;

      throw new Error(
        `groupBy orderBy key "${key}" must be one of the by columns on table ${this.table.sqlName}`,
      );
    }
  }

  private buildInsertValues(
    nextPlaceholder: NextPlaceholder,
    data: Record<string, unknown>,
  ) {
    const provided = new Map<string, unknown>(Object.entries(data));
    const sqlNames: string[] = [];
    const values: string[] = [];
    const params: unknown[] = [];

    for (const [jsKey, column] of Object.entries(this.table.columns)) {
      sqlNames.push(quoteIdentifier(column.sqlName));
      values.push(
        bindCreateValue(column, provided.get(jsKey), nextPlaceholder, params),
      );
    }

    return { columns: sqlNames.join(", "), values: values.join(", "), params };
  }

  private buildReturning(
    nextPlaceholder: NextPlaceholder,
    scope: QueryScope | undefined,
    options: Omit<QueryBuilderReturningInput<T, R>, "where">,
  ) {
    const columns = this.columnsFor(options.select);
    const include = this.buildInclude(
      nextPlaceholder,
      scope,
      options.include,
      false,
    );

    return { sql: selectClauseBuilder.buildList(columns, include), include };
  }

  private buildWhere(
    nextPlaceholder: NextPlaceholder,
    where: TableWhere<T, R> | undefined,
    scope: QueryScope | undefined,
    columnQualifier?: string,
  ) {
    return WhereBuilder.from({
      spec: this.spec,
      nextPlaceholder,
      table: this.table,
      where: withScope(this.table, where, scope) as TableWhere<T, R>,
      relations: this.relations,
      tableRelationsMap: this.tableRelationsMap,
      scope,
      parentAlias: this.tableName,
      columnQualifier,
    });
  }

  private buildInclude(
    nextPlaceholder: NextPlaceholder,
    scope: QueryScope | undefined,
    include: TableInclude<R> | undefined,
    allowJoins: boolean,
  ): IncludeClause {
    return includeBuilder.build({
      spec: this.spec,
      nextPlaceholder,
      table: this.table,
      parentAlias: this.tableName,
      relations: this.relations,
      tableRelationsMap: this.tableRelationsMap,
      omitMap: this.omitMap,
      scope,
      include,
      allowJoins,
    });
  }

  private buildSelectIncludeWhere(
    nextPlaceholder: NextPlaceholder,
    scope: QueryScope | undefined,
    input: QueryBuilderSelectInput<T, R>,
  ) {
    const include = this.buildInclude(
      nextPlaceholder,
      scope,
      input.include,
      input.allowJoins,
    );
    const where = this.buildWhere(nextPlaceholder, input.where, scope);
    let qualifier: string | undefined;

    if (include.joins.length) {
      qualifier = this.tableName;
    }

    const columns = this.columnsFor(input.select, qualifier);
    const selectColumns = selectClauseBuilder.buildList(columns, include);

    return { include, where, selectColumns };
  }

  private buildWhereIncludeReturning(
    nextPlaceholder: NextPlaceholder,
    scope: QueryScope | undefined,
    input: QueryBuilderReturningInput<T, R>,
  ) {
    const where = this.buildWhere(nextPlaceholder, input.where, scope);
    const columns = this.columnsFor(input.select);
    const include = this.buildInclude(
      nextPlaceholder,
      scope,
      input.include,
      false,
    );
    const returning = selectClauseBuilder.buildList(columns, include);

    return { where, include, returning };
  }
}
