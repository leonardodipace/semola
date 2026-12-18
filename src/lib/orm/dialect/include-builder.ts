import type {
  Relation,
  TableOrderBy,
  TableRelations,
  TableWhere,
} from "../orm/types.js";
import type { Table } from "../table/types.js";
import { quoteIdentifier, quoteLiteral } from "../utils.js";
import { foreignKeyResolver } from "./foreign-key.js";
import { selectClauseBuilder } from "./select-clause.js";
import type {
  BuildIncludeClauseInput,
  BuildRelationInput,
  IncludeClause,
  IncludeDescriptor,
  JsonObjectInput,
  RelationEntry,
  RelationListInput,
  RelationParts,
  RelationQueryOptions,
  RelationSubqueryResult,
} from "./types.js";
import {
  buildManyToManyLink,
  WhereBuilder,
  withScope,
} from "./where-builder.js";

const EMPTY_INCLUDE: IncludeClause = {
  sql: "",
  joins: [],
  params: [],
  descriptors: [],
};

export class IncludeBuilder {
  public build<T extends Table, R extends TableRelations>(
    input: BuildIncludeClauseInput<T, R>,
  ): IncludeClause {
    if (!input.include) return EMPTY_INCLUDE;

    const entries = this.buildRelationList({
      context: {
        spec: input.spec,
        nextPlaceholder: input.nextPlaceholder,
        tableRelationsMap: input.tableRelationsMap,
        omitMap: input.omitMap ?? new Map(),
        scope: input.scope,
      },
      table: input.table,
      parentAlias: input.parentAlias,
      relations: input.relations,
      include: input.include,
      depth: 0,
      allowJoins: input.allowJoins ?? false,
    });

    if (!entries.length) return EMPTY_INCLUDE;

    return {
      sql: entries
        .map((entry) => `${entry.sql} AS ${quoteIdentifier(entry.name)}`)
        .join(", "),
      joins: entries.flatMap((entry) => entry.joins),
      params: entries.flatMap((entry) => entry.params),
      descriptors: entries.map((entry) => entry.descriptor),
    };
  }

  private buildRelationList(input: RelationListInput) {
    const entries: RelationEntry[] = [];

    if (!input.include) return entries;

    for (const [relationName, includeValue] of Object.entries(input.include)) {
      if (!includeValue) continue;

      const relation = input.relations[relationName];

      if (!relation) {
        throw new Error(
          `Unknown relation ${relationName} on table ${input.table.sqlName}`,
        );
      }

      const result = this.buildRelation({
        context: input.context,
        parentTable: input.table,
        parentAlias: input.parentAlias,
        relation,
        relationName,
        includeValue,
        depth: input.depth,
        position: entries.length,
        allowJoins: input.allowJoins,
      });

      entries.push({ ...result, name: relationName });
    }

    return entries;
  }

  private buildRelation(input: BuildRelationInput): RelationSubqueryResult {
    if (input.includeValue !== true) {
      if (!this.isRelationIncludeOptions(input.includeValue)) {
        throw new Error(
          `Invalid include options for relation ${input.relationName} on table ${input.parentTable.sqlName}`,
        );
      }
    }

    if (input.relation._type !== "hasOne") {
      return this.buildToManySubquery(input);
    }

    const lateralFunction = input.context.spec.lateralJsonObjectFunctionName;

    if (input.allowJoins) {
      if (lateralFunction)
        return this.buildLateralHasOne(input, lateralFunction);
    }

    return this.buildHasOneSubquery(input);
  }

  private resolveHasOne(input: BuildRelationInput) {
    if (input.relation._type !== "hasOne") {
      throw new Error(`Expected hasOne relation for ${input.relationName}`);
    }

    return foreignKeyResolver.resolveHasOne({
      sourceTable: input.parentTable,
      relationTable: input.relation._table,
      relationForeignKey: input.relation._foreignKey,
    });
  }

  private buildParts(
    input: BuildRelationInput,
    relationAlias: string,
    objectFunctionName = input.context.spec.jsonObjectFunctionName,
  ): RelationParts {
    const options = this.getRelationOptions(input.includeValue);
    const relationTable = input.relation._table;
    const nested = this.buildRelationList({
      context: input.context,
      table: relationTable,
      parentAlias: relationAlias,
      relations: input.context.tableRelationsMap.get(relationTable) ?? {},
      include: options.include,
      depth: input.depth + 1,
      allowJoins: false,
    });
    const jsonObject = this.buildJsonObject({
      context: input.context,
      alias: relationAlias,
      table: relationTable,
      nested,
      select: options.select,
      functionName: objectFunctionName,
    });

    return { relationTable, relationAlias, options, jsonObject, nested };
  }

  private buildWhere(input: BuildRelationInput, parts: RelationParts) {
    return WhereBuilder.from({
      spec: input.context.spec,
      nextPlaceholder: input.context.nextPlaceholder,
      table: parts.relationTable,
      where: withScope(
        parts.relationTable,
        parts.options.where,
        input.context.scope,
      ) as TableWhere<Table>,
      tableRelationsMap: input.context.tableRelationsMap,
      scope: input.context.scope,
      parentAlias: parts.relationAlias,
      depth: input.depth + 1,
    });
  }

  // Pre-limited rows join each single-row relation once; LATERAL keeps the plan an index lookup.
  private buildLateralHasOne(
    input: BuildRelationInput,
    objectFunctionName: string,
  ): RelationSubqueryResult {
    // The leading position keeps aliases distinct from each other and the base table, even after Postgres truncates names.
    const alias = quoteIdentifier(
      `join${input.position}_${input.parentTable.sqlName}`,
    );
    const single = this.buildSingleRowQuery(input, objectFunctionName);

    return {
      sql: `${alias}."value"`,
      joins: [`LEFT JOIN LATERAL (${single.sql}) AS ${alias} ON true`],
      params: single.params,
      descriptor: single.descriptor,
    };
  }

  private buildHasOneSubquery(
    input: BuildRelationInput,
  ): RelationSubqueryResult {
    const single = this.buildSingleRowQuery(input);

    return {
      sql: `(${single.sql})`,
      joins: [],
      params: single.params,
      descriptor: single.descriptor,
    };
  }

  private buildSingleRowQuery(
    input: BuildRelationInput,
    objectFunctionName?: string,
  ) {
    const { localForeignKey, target } = this.resolveHasOne(input);
    const parts = this.buildParts(
      input,
      this.subqueryAlias(input),
      objectFunctionName,
    );
    const where = this.buildWhere(input, parts);
    const fkCondition = `${parts.relationAlias}.${quoteIdentifier(target.sqlName)} = ${input.parentAlias}.${quoteIdentifier(localForeignKey.sqlName)}`;
    const whereSql = this.joinWhereSql(fkCondition, where.sql);

    return {
      sql: `SELECT ${parts.jsonObject} AS "value" FROM ${quoteIdentifier(parts.relationTable.sqlName)} AS ${parts.relationAlias} WHERE ${whereSql} LIMIT 1`,
      params: [
        ...parts.nested.flatMap((entry) => entry.params),
        ...where.params,
      ],
      descriptor: this.descriptor(input, "hasOne", parts.nested),
    };
  }

  private buildToManySubquery(
    input: BuildRelationInput,
  ): RelationSubqueryResult {
    const parts = this.buildParts(input, this.subqueryAlias(input));
    const spec = input.context.spec;
    const linkParams: unknown[] = [];
    const link = this.buildToManyLink(input, parts.relationAlias, linkParams);
    const where = this.buildWhere(input, parts);
    const orderBy = selectClauseBuilder.buildOrderBy(
      parts.relationTable,
      parts.options.orderBy as TableOrderBy<Table>,
    );
    const pagination = selectClauseBuilder.buildPagination(
      spec,
      input.context.nextPlaceholder,
      parts.options.take,
      parts.options.skip,
    );
    const whereSql = this.joinWhereSql(link, where.sql);
    const from = `${quoteIdentifier(parts.relationTable.sqlName)} AS ${parts.relationAlias}`;
    const aggregate = `${spec.jsonArrayAggregateFunctionName}(${parts.jsonObject})`;
    const rows = `SELECT * FROM ${from} WHERE ${whereSql}`;
    let limitedRows = rows;

    if (orderBy) limitedRows = `${limitedRows} ORDER BY ${orderBy}`;

    if (pagination.sql) limitedRows = `${limitedRows} ${pagination.sql}`;

    let subquery = `SELECT ${aggregate} FROM ${from} WHERE ${whereSql}`;

    // Ordering and pagination need the rows limited before they are aggregated.
    if (limitedRows !== rows) {
      subquery = `SELECT ${aggregate} FROM (${limitedRows}) AS ${parts.relationAlias}`;
    }

    return {
      sql: `COALESCE((${subquery}), ${spec.emptyJsonArrayLiteral})`,
      joins: [],
      params: [
        ...parts.nested.flatMap((entry) => entry.params),
        ...linkParams,
        ...where.params,
        ...pagination.params,
      ],
      descriptor: this.descriptor(input, "hasMany", parts.nested),
    };
  }

  private buildToManyLink(
    input: BuildRelationInput,
    relationAlias: string,
    params: unknown[],
  ) {
    const relation: Relation = input.relation;

    if (relation._type === "manyToMany") {
      return buildManyToManyLink({
        spec: input.context.spec,
        nextPlaceholder: input.context.nextPlaceholder,
        tableRelationsMap: input.context.tableRelationsMap,
        scope: input.context.scope,
        sourceTable: input.parentTable,
        relation,
        relationAlias,
        parentAlias: input.parentAlias,
        depth: input.depth,
        params,
      });
    }

    const { fk: foreignKey, source: sourceColumn } =
      foreignKeyResolver.resolveHasMany(input.parentTable, relation._table);

    return `${relationAlias}.${quoteIdentifier(foreignKey.sqlName)} = ${input.parentAlias}.${quoteIdentifier(sourceColumn.sqlName)}`;
  }

  private subqueryAlias(input: BuildRelationInput) {
    return quoteIdentifier(
      `include${input.depth}_${input.relationName}__${input.relation._table.sqlName}`,
    );
  }

  private descriptor(
    input: BuildRelationInput,
    type: IncludeDescriptor["type"],
    nested: RelationEntry[],
  ): IncludeDescriptor {
    return {
      name: input.relationName,
      type,
      table: input.relation._table,
      nested: nested.map((entry) => entry.descriptor),
    };
  }

  private buildJsonObject(input: JsonObjectInput) {
    const { context, alias, table, nested, select } = input;
    const hasSelect = select !== undefined && Object.keys(select).length > 0;
    const omitted = context.omitMap.get(table);
    const pairs: string[] = [];

    if (hasSelect) {
      for (const key of Object.keys(select)) {
        if (!(key in table.columns)) {
          throw new Error(
            `Unknown select key "${key}" on table ${table.sqlName}`,
          );
        }
      }
    }

    for (const [jsKey, column] of Object.entries(table.columns)) {
      if (hasSelect) {
        if (!select?.[jsKey]) continue;
      } else if (omitted?.has(jsKey)) {
        continue;
      }

      pairs.push(
        quoteLiteral(jsKey),
        `${alias}.${quoteIdentifier(column.sqlName)}`,
      );
    }

    for (const entry of nested) {
      pairs.push(quoteLiteral(entry.name), entry.sql);
    }

    return `${input.functionName}(${pairs.join(", ")})`;
  }

  private joinWhereSql(fkCondition: string, whereSql: string) {
    if (whereSql) return `${fkCondition} AND ${whereSql}`;

    return fkCondition;
  }

  private isRelationIncludeOptions(value: unknown) {
    if (typeof value !== "object") return false;
    if (value === null) return false;
    if (Array.isArray(value)) return false;

    return true;
  }

  private getRelationOptions(includeValue: unknown) {
    const options: RelationQueryOptions = {};

    if (typeof includeValue !== "object") return options;
    if (includeValue === null) return options;

    Object.assign(options, includeValue);

    return options;
  }
}

export const includeBuilder = new IncludeBuilder();
