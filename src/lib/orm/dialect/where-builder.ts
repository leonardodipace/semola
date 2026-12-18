import type { Column } from "../column/types.js";
import type {
  QueryScope,
  Relation,
  TableRelations,
  TableWhere,
} from "../orm/types.js";
import type { Table } from "../table/types.js";
import { quoteIdentifier } from "../utils.js";
import { foreignKeyResolver } from "./foreign-key.js";
import { serializeColumnValue, serializeParam } from "./sql-helpers.js";
import type {
  BuildWhereClauseInput,
  CollectedLogicalWhere,
  DialectSpec,
  LogicalJoinOperator,
  LogicalNotOperator,
  LogicalWhereJoinKey,
  LogicalWhereKey,
  ManyToManyLinkInput,
  NextPlaceholder,
  ParsedRelationFilter,
  RelationFilterInput,
  RelationFilterKey,
  SqlFragment,
} from "./types.js";

const FALSE_WHERE_SQL = "(1 = 0)";
const TRUE_WHERE_SQL = "(1 = 1)";
const MAX_RELATION_DEPTH = 32;
const TO_MANY_FILTER_KEYS = ["every", "some", "none"] as const;
// one() keeps every/some/none, which it accepted before is/isNot existed.
const HAS_ONE_FILTER_KEYS = ["is", "isNot", ...TO_MANY_FILTER_KEYS] as const;
const NULL_RELATION_FILTERS = new Set(["is", "isNot"]);
const LIKE_OPERATORS = new Set(["startsWith", "endsWith", "contains"]);
// Operators with no case-insensitive form; mode "insensitive" on them throws instead of being ignored.
const UNFOLDED_OPERATORS = new Set([
  "in",
  "notIn",
  "between",
  "has",
  "hasSome",
  "hasEvery",
  "isEmpty",
]);
const ARRAY_OPERATORS = new Set(["has", "hasSome", "hasEvery", "isEmpty"]);

const escapeLikeValue = (value: unknown) => {
  const escaped = `${serializeParam(value)}`
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");

  return serializeParam(escaped);
};

const OPERATORS = {
  equals: {
    sql: (ph: string) => `= ${ph}`,
    transform: (v: unknown) => serializeParam(v),
  },
  gt: {
    sql: (ph: string) => `> ${ph}`,
    transform: (v: unknown) => serializeParam(v),
  },
  gte: {
    sql: (ph: string) => `>= ${ph}`,
    transform: (v: unknown) => serializeParam(v),
  },
  lt: {
    sql: (ph: string) => `< ${ph}`,
    transform: (v: unknown) => serializeParam(v),
  },
  lte: {
    sql: (ph: string) => `<= ${ph}`,
    transform: (v: unknown) => serializeParam(v),
  },
  startsWith: {
    sql: (ph: string) => `LIKE ${ph} ESCAPE '\\'`,
    transform: (v: unknown) => serializeParam(`${escapeLikeValue(v)}%`),
  },
  endsWith: {
    sql: (ph: string) => `LIKE ${ph} ESCAPE '\\'`,
    transform: (v: unknown) => serializeParam(`%${escapeLikeValue(v)}`),
  },
  contains: {
    sql: (ph: string) => `LIKE ${ph} ESCAPE '\\'`,
    transform: (v: unknown) => serializeParam(`%${escapeLikeValue(v)}%`),
  },
} as const;

export const isPlainObject = (value: unknown) => {
  if (value === null) return false;

  if (typeof value !== "object") return false;

  if (Array.isArray(value)) return false;

  if (value instanceof Date) return false;

  const prototype = Object.getPrototypeOf(value);

  if (prototype === null) return true;

  if (prototype === Object.prototype) return true;

  return false;
};

const isInsensitive = (operators: Record<string, unknown>) => {
  if (operators.mode === "insensitive") return true;

  if (operators.mode === undefined) return false;

  if (operators.mode === "default") return false;

  throw new Error(`Unknown where mode: ${String(operators.mode)}`);
};

export const withScope = (
  table: Table,
  where: Record<string, unknown> | undefined,
  scope: QueryScope | undefined,
) => {
  const scopeWhere = scope?.(table);

  if (!scopeWhere) return where;

  if (!where) return scopeWhere;

  return { $and: [where, scopeWhere] };
};

export class WhereBuilder<
  T extends Table,
  R extends TableRelations = Record<never, never>,
> {
  private clauses: string[] = [];
  private params: unknown[] = [];

  private constructor(
    private input: BuildWhereClauseInput<T, R>,
    private spec: DialectSpec,
    private nextPlaceholder: NextPlaceholder,
    private relations: TableRelations | undefined,
  ) {}

  public static from<T extends Table, R extends TableRelations>(
    input: BuildWhereClauseInput<T, R>,
  ): SqlFragment {
    if ((input.depth ?? 0) > MAX_RELATION_DEPTH) {
      throw new Error(
        `Where nests more than ${MAX_RELATION_DEPTH} relation levels; check for $scope rules that filter through each other`,
      );
    }

    const builder = new WhereBuilder(
      input,
      input.spec,
      input.nextPlaceholder,
      input.relations ?? input.tableRelationsMap?.get(input.table),
    );

    return builder.build(input.where);
  }

  public build(where?: TableWhere<T, R>): SqlFragment {
    if (!where) return { sql: "", params: [] };

    for (const [jsKey, value] of Object.entries(where)) {
      if (value === undefined) continue;

      const logicalKey = this.getLogicalWhereKey(jsKey);

      if (logicalKey) {
        this.appendLogical(logicalKey, value);
        continue;
      }

      const relation = this.relations?.[jsKey];

      if (relation) {
        if (this.readsAsRelationFilter(jsKey, relation, value)) {
          this.appendRelation(relation, jsKey, value);
          continue;
        }
      }

      this.appendField(jsKey, value);
    }

    const operator: LogicalJoinOperator = "AND";
    const sql = this.clauses.join(` ${operator} `);

    return { sql, params: this.params };
  }

  // A column sharing a relation's key wins unless the value is shaped like a relation filter.
  private readsAsRelationFilter(
    jsKey: string,
    relation: Relation,
    value: unknown,
  ) {
    if (!this.table.columns[jsKey]) return true;
    if (!isPlainObject(value)) return false;

    const filter = value as Record<string, unknown>;

    return this.relationFilterKeys(relation).some((key) => key in filter);
  }

  private get table() {
    return this.input.table;
  }

  private get parentAlias() {
    return this.input.parentAlias ?? quoteIdentifier(this.table.sqlName);
  }

  private get depth() {
    return this.input.depth ?? 0;
  }

  private columnSql(column: Column) {
    const name = quoteIdentifier(column.sqlName);

    if (!this.input.columnQualifier) return name;

    return `${this.input.columnQualifier}.${name}`;
  }

  private appendField(jsKey: string, value: unknown) {
    const column = this.table.columns[jsKey];

    if (!column) {
      throw new Error(
        `Unknown where key "${jsKey}" on table ${this.table.sqlName}`,
      );
    }

    const sqlName = this.columnSql(column);

    if (!isPlainObject(value)) {
      this.clauses.push(this.buildDirect(column, sqlName, value));
      return;
    }

    const operators = value as Record<string, unknown>;
    const clauses = this.buildOperators(
      column,
      sqlName,
      jsKey,
      operators,
      isInsensitive(operators),
    );

    this.clauses.push(...clauses);
  }

  private buildDirect(column: Column, sqlName: string, value: unknown) {
    if (value === null) return `${sqlName} IS NULL`;

    this.params.push(serializeColumnValue(column, value));

    return `${sqlName} = ${this.nextPlaceholder(column)}`;
  }

  private buildOperators(
    column: Column,
    sqlName: string,
    jsKey: string,
    operators: Record<string, unknown>,
    insensitive: boolean,
  ) {
    const entries = Object.entries(operators).filter(([op]) => op !== "mode");

    if (!entries.length) {
      throw new Error(`Missing where operator for field ${jsKey}`);
    }

    const clauses: string[] = [];

    for (const [op, operand] of entries) {
      // Skipping it would drop the filter, so an update or delete would touch every row.
      if (operand === undefined) {
        throw new Error(`Where operator ${op} for field ${jsKey} is undefined`);
      }

      const clause = this.buildOperator(
        column,
        sqlName,
        jsKey,
        op,
        operand,
        insensitive,
      );

      if (clause) clauses.push(clause);
    }

    return clauses;
  }

  private buildOperator(
    column: Column,
    sqlName: string,
    jsKey: string,
    op: string,
    operand: unknown,
    insensitive: boolean,
  ) {
    if (insensitive) {
      if (UNFOLDED_OPERATORS.has(op)) {
        throw new Error(`mode "insensitive" does not apply to ${op}`);
      }
    }

    if (op === "in" || op === "notIn") {
      return this.buildInOperator(column, sqlName, jsKey, op, operand);
    }

    if (op === "between") {
      return this.buildBetweenOperator(column, sqlName, jsKey, operand);
    }

    if (op === "not") {
      return this.buildNotOperator(
        column,
        sqlName,
        jsKey,
        operand,
        insensitive,
      );
    }

    if (ARRAY_OPERATORS.has(op)) {
      return this.buildArrayOperator(column, sqlName, jsKey, op, operand);
    }

    const operator = OPERATORS[op as keyof typeof OPERATORS];

    if (!operator) {
      throw new Error(`Unknown where operator: ${op} for field ${jsKey}`);
    }

    if (op === "equals") {
      if (operand === null) return `${sqlName} IS NULL`;
    }

    if (insensitive) {
      return this.buildInsensitiveOperator(column, sqlName, op, operand);
    }

    const placeholder = this.nextPlaceholder(column);

    this.params.push(operator.transform(serializeColumnValue(column, operand)));

    return `${sqlName} ${operator.sql(placeholder)}`;
  }

  private buildInsensitiveOperator(
    column: Column,
    sqlName: string,
    op: string,
    operand: unknown,
  ) {
    if (op !== "equals") {
      if (!LIKE_OPERATORS.has(op)) {
        throw new Error(`mode "insensitive" does not apply to ${op}`);
      }
    }

    // Postgres has no ILIKE on uuid, and uuids compare case-insensitively already.
    if (column.sqlType === "uuid") {
      throw new Error(
        `mode "insensitive" does not apply to uuid column ${column.sqlName}`,
      );
    }

    // Postgres has no ILIKE on native enum types either.
    if (column.type === "enum") {
      if (column.pgType !== undefined) {
        throw new Error(
          `mode "insensitive" does not apply to enum column ${column.sqlName}`,
        );
      }
    }

    const placeholder = this.nextPlaceholder();
    const serialized = serializeColumnValue(column, operand);
    const operator = OPERATORS[op as keyof typeof OPERATORS];
    let value = escapeLikeValue(serialized);

    if (op !== "equals") {
      value = operator.transform(serialized);
    }

    this.params.push(value);

    return this.spec.insensitiveLike(sqlName, placeholder);
  }

  private buildNotOperator(
    column: Column,
    sqlName: string,
    jsKey: string,
    operand: unknown,
    insensitive: boolean,
  ) {
    if (operand === null) return `${sqlName} IS NOT NULL`;

    if (!isPlainObject(operand)) {
      if (insensitive) {
        const clause = this.buildInsensitiveOperator(
          column,
          sqlName,
          "equals",
          operand,
        );

        return `NOT (${clause})`;
      }

      this.params.push(serializeColumnValue(column, operand));

      return `${sqlName} <> ${this.nextPlaceholder(column)}`;
    }

    const nested = operand as Record<string, unknown>;
    const clauses = this.buildOperators(
      column,
      sqlName,
      jsKey,
      nested,
      insensitive || isInsensitive(nested),
    );

    // Operators without a clause match every row (notIn: []), so their negation matches none.
    if (!clauses.length) return FALSE_WHERE_SQL;

    return `NOT (${clauses.join(" AND ")})`;
  }

  private buildArrayOperator(
    column: Column,
    sqlName: string,
    jsKey: string,
    op: string,
    operand: unknown,
  ) {
    if (column.type !== "array") {
      throw new Error(`Where operator ${op} needs an array column (${jsKey})`);
    }

    const operators = this.spec.arrayOperators;

    if (op === "isEmpty") {
      if (typeof operand !== "boolean") {
        throw new Error(
          `Expected boolean for where operator: isEmpty for field ${jsKey}`,
        );
      }

      return operators.isEmpty(sqlName, operand);
    }

    if (op === "has") {
      this.params.push(serializeParam(operand));

      return operators.has(sqlName, this.nextPlaceholder(column.element));
    }

    if (!Array.isArray(operand)) {
      throw new Error(
        `Expected array for where operator: ${op} for field ${jsKey}`,
      );
    }

    this.params.push(serializeColumnValue(column, operand));

    if (op === "hasSome") {
      return operators.hasSome(sqlName, this.nextPlaceholder(column));
    }

    return operators.hasEvery(sqlName, this.nextPlaceholder(column));
  }

  private buildInOperator(
    column: Column,
    sqlName: string,
    jsKey: string,
    op: string,
    operand: unknown,
  ) {
    if (!Array.isArray(operand)) {
      throw new Error(
        `Expected array for where operator: ${op} for field ${jsKey}`,
      );
    }

    if (op === "in" && operand.length === 0) {
      return FALSE_WHERE_SQL;
    }

    if (op === "notIn" && operand.length === 0) {
      return undefined;
    }

    const placeholders = operand.map(() => this.nextPlaceholder(column));
    let keyword = "NOT IN";

    if (op === "in") {
      keyword = "IN";
    }

    for (const item of operand) {
      this.params.push(serializeColumnValue(column, item));
    }

    return `${sqlName} ${keyword} (${placeholders.join(", ")})`;
  }

  private buildBetweenOperator(
    column: Column,
    sqlName: string,
    jsKey: string,
    operand: unknown,
  ) {
    if (!Array.isArray(operand)) {
      throw new Error(
        `Expected array for where operator: between for field ${jsKey}`,
      );
    }

    if (operand.length !== 2) {
      throw new Error(
        `Expected 2-element array for where operator: between for field ${jsKey}`,
      );
    }

    const [min, max] = operand;
    const ph1 = this.nextPlaceholder(column);
    const ph2 = this.nextPlaceholder(column);

    this.params.push(
      serializeColumnValue(column, min),
      serializeColumnValue(column, max),
    );

    return `${sqlName} BETWEEN ${ph1} AND ${ph2}`;
  }

  private appendLogical(jsKey: LogicalWhereKey, value: unknown) {
    const collected = this.collectLogicalClauses(jsKey, value);

    if (typeof collected === "string") {
      this.clauses.push(collected);
      return;
    }

    if (!collected.nestedClauses.length) return;

    this.params.push(...collected.nestedParams);

    if (jsKey === "$not") {
      const operator: LogicalNotOperator = "NOT";
      const joinOperator: LogicalJoinOperator = "AND";
      const negatedClauses = collected.nestedClauses.map(
        (nestedClause) => `${operator} (${nestedClause})`,
      );
      const combinedNegatedClause = negatedClauses.join(` ${joinOperator} `);

      this.clauses.push(combinedNegatedClause);

      return;
    }

    const operator = this.getLogicalOperator(jsKey);

    this.clauses.push(`(${collected.nestedClauses.join(` ${operator} `)})`);
  }

  private collectLogicalClauses(
    jsKey: LogicalWhereKey,
    value: unknown,
  ): CollectedLogicalWhere {
    const values = this.getLogicalWhereValues(jsKey, value);
    const nestedClauses: string[] = [];
    const nestedParams: unknown[] = [];

    for (const nestedValue of values) {
      if (!isPlainObject(nestedValue)) {
        throw new Error(`${jsKey} where value must contain object filters`);
      }

      const nested = WhereBuilder.from({
        ...this.input,
        relations: this.relations,
        where: nestedValue as TableWhere<T>,
      });

      // Keep going so placeholders already used by earlier branches keep their params.
      if (!nested.sql) {
        if (jsKey === "$or") nestedClauses.push(TRUE_WHERE_SQL);

        continue;
      }

      nestedClauses.push(`(${nested.sql})`);
      nestedParams.push(...nested.params);
    }

    if (jsKey === "$or" && !nestedClauses.length) return FALSE_WHERE_SQL;

    return { nestedClauses, nestedParams };
  }

  private appendRelation(
    relation: Relation,
    relationName: string,
    value: unknown,
  ) {
    const filters = this.parseRelationFilters(relation, relationName, value);

    for (const filter of filters) {
      this.clauses.push(
        this.buildRelationFilter({
          relation,
          relationName,
          parentAlias: this.parentAlias,
          ...filter,
        }),
      );
    }
  }

  private buildRelationFilter(input: RelationFilterInput) {
    const relationTable = input.relation._table;
    const relationAlias = quoteIdentifier(
      `where${this.depth}_${input.relationName}__${relationTable.sqlName}`,
    );
    const link = this.buildRelationLink(input, relationAlias);
    const visible = this.buildNestedWhere(
      relationTable,
      relationAlias,
      this.input.scope?.(relationTable),
    );
    const condition = this.buildNestedWhere(
      relationTable,
      relationAlias,
      input.where ?? undefined,
    );
    const visibleSql = [link, visible.sql].filter(Boolean).join(" AND ");

    this.params.push(...visible.params, ...condition.params);

    const from = `${quoteIdentifier(relationTable.sqlName)} AS ${relationAlias}`;
    const conditionSql = condition.sql || TRUE_WHERE_SQL;
    const exists = (negateCondition: boolean) => {
      if (input.where === null) {
        return `EXISTS (SELECT 1 FROM ${from} WHERE ${visibleSql})`;
      }

      if (negateCondition) {
        // A NULL condition counts as a violation, so every cannot match through it.
        return `EXISTS (SELECT 1 FROM ${from} WHERE ${visibleSql} AND NOT COALESCE((${conditionSql}), ${FALSE_WHERE_SQL}))`;
      }

      return `EXISTS (SELECT 1 FROM ${from} WHERE ${visibleSql} AND (${conditionSql}))`;
    };

    return this.combineRelationExists(input.key, input.where, exists);
  }

  private combineRelationExists(
    key: RelationFilterKey,
    where: ParsedRelationFilter["where"],
    exists: (negateCondition: boolean) => string,
  ) {
    if (key === "some") return exists(false);
    if (key === "none") return `NOT ${exists(false)}`;
    if (key === "every") return `NOT ${exists(true)}`;

    if (key === "is") {
      if (where === null) return `NOT ${exists(false)}`;

      return exists(false);
    }

    if (where === null) return exists(false);

    return `NOT ${exists(false)}`;
  }

  private buildNestedWhere(
    table: Table,
    alias: string,
    where: Record<string, unknown> | undefined,
  ) {
    return WhereBuilder.from({
      spec: this.spec,
      nextPlaceholder: this.nextPlaceholder,
      table,
      where: where as TableWhere<Table>,
      tableRelationsMap: this.input.tableRelationsMap,
      scope: this.input.scope,
      parentAlias: alias,
      depth: this.depth + 1,
    });
  }

  private buildRelationLink(input: RelationFilterInput, relationAlias: string) {
    const relation = input.relation;

    if (relation._type === "hasMany") {
      const { fk: foreignKey, source: sourceColumn } =
        foreignKeyResolver.resolveHasMany(this.table, relation._table);

      return `${relationAlias}.${quoteIdentifier(foreignKey.sqlName)} = ${input.parentAlias}.${quoteIdentifier(sourceColumn.sqlName)}`;
    }

    if (relation._type === "hasOne") {
      const { localForeignKey, target } = foreignKeyResolver.resolveHasOne({
        sourceTable: this.table,
        relationTable: relation._table,
        relationForeignKey: relation._foreignKey,
      });

      return `${relationAlias}.${quoteIdentifier(target.sqlName)} = ${input.parentAlias}.${quoteIdentifier(localForeignKey.sqlName)}`;
    }

    return buildManyToManyLink({
      spec: this.spec,
      nextPlaceholder: this.nextPlaceholder,
      tableRelationsMap: this.input.tableRelationsMap,
      scope: this.input.scope,
      sourceTable: this.table,
      relation,
      relationAlias,
      parentAlias: input.parentAlias,
      depth: this.depth,
      params: this.params,
    });
  }

  private parseRelationFilters(
    relation: Relation,
    relationName: string,
    value: unknown,
  ): ParsedRelationFilter[] {
    if (!isPlainObject(value)) {
      throw new Error(
        `Relation where filter for ${relationName} must be an object`,
      );
    }

    const filter = value as Record<string, unknown>;
    const allowedKeys: readonly string[] = this.relationFilterKeys(relation);
    const filters: ParsedRelationFilter[] = [];
    const unknownKeys = Object.keys(filter).filter((key) => {
      return !allowedKeys.includes(key);
    });

    if (unknownKeys.length) {
      throw new Error(
        `Relation where filter for ${relationName} has unknown operators: ${unknownKeys.join(", ")}`,
      );
    }

    for (const filterKey of this.relationFilterKeys(relation)) {
      const nestedWhere = filter[filterKey];

      if (nestedWhere === undefined) continue;

      if (nestedWhere === null) {
        if (NULL_RELATION_FILTERS.has(filterKey)) {
          filters.push({ key: filterKey, where: null });
          continue;
        }
      }

      if (!isPlainObject(nestedWhere)) {
        throw new Error(`Relation where filter ${filterKey} must be an object`);
      }

      filters.push({ key: filterKey, where: nestedWhere as TableWhere<Table> });
    }

    if (filters.length === 0) {
      throw new Error(
        `Relation where filter for ${relationName} must include at least one of ${allowedKeys.join(", ")}`,
      );
    }

    return filters;
  }

  private relationFilterKeys(relation: Relation): readonly RelationFilterKey[] {
    if (relation._type === "hasOne") return HAS_ONE_FILTER_KEYS;

    return TO_MANY_FILTER_KEYS;
  }

  private getLogicalWhereKey(jsKey: string): LogicalWhereKey | null {
    if (jsKey === "$and") return jsKey;
    if (jsKey === "$not") return jsKey;
    if (jsKey === "$or") return jsKey;

    return null;
  }

  private getLogicalOperator(jsKey: LogicalWhereJoinKey): LogicalJoinOperator {
    if (jsKey === "$or") return "OR";

    return "AND";
  }

  private getLogicalWhereValues(jsKey: LogicalWhereKey, value: unknown) {
    if (jsKey === "$or" && !Array.isArray(value)) {
      throw new Error("$or where value must be an array");
    }

    if (Array.isArray(value)) return value;

    return [value];
  }
}

// `target IN (SELECT join.to FROM join WHERE join.from = parent.source)`, shared by filters and includes.
export const buildManyToManyLink = (input: ManyToManyLinkInput) => {
  const link = foreignKeyResolver.resolveManyToMany(
    input.sourceTable,
    input.relation,
  );
  const throughAlias = quoteIdentifier(
    `through${input.depth}_${link.through.sqlName}`,
  );
  const throughScope = WhereBuilder.from({
    spec: input.spec,
    nextPlaceholder: input.nextPlaceholder,
    table: link.through,
    where: input.scope?.(link.through) as TableWhere<Table>,
    tableRelationsMap: input.tableRelationsMap,
    scope: input.scope,
    parentAlias: throughAlias,
    depth: input.depth + 1,
  });
  let joinWhere = `${throughAlias}.${quoteIdentifier(link.fromColumn.sqlName)} = ${input.parentAlias}.${quoteIdentifier(link.sourceColumn.sqlName)}`;

  if (throughScope.sql) {
    joinWhere = `${joinWhere} AND ${throughScope.sql}`;
  }

  input.params.push(...throughScope.params);

  return `${input.relationAlias}.${quoteIdentifier(link.targetColumn.sqlName)} IN (SELECT ${throughAlias}.${quoteIdentifier(link.toColumn.sqlName)} FROM ${quoteIdentifier(link.through.sqlName)} AS ${throughAlias} WHERE ${joinWhere})`;
};
