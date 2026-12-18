import type { SqlExecutor, SqlTransaction } from "../client/types.js";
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
  HasOne,
  ManyToMany,
  QueryScope,
  Relation,
  TableRelations,
  TableSelect,
  UpdateManyOptions,
  UpdateOptions,
  UpsertOptions,
} from "../orm/types.js";
import type { Table } from "../table/types.js";
import { foreignKeyResolver } from "./foreign-key.js";
import { DialectQueryBuilder } from "./query-builder.js";
import { RowParser } from "./row-parser.js";
import {
  COLUMN_VALUE_AGGREGATES,
  columnKey,
  keyColumnsOf,
  primaryKeysOf,
} from "./sql-helpers.js";
import type {
  AggregateField,
  AggregateQuery,
  CreateDialectInput,
  HasManyWriteInput,
  HasOneWriteInput,
  RelationWriteOptions,
  ReturningQuery,
  Row,
} from "./types.js";

const isLinkKey = (primaryKey: string[], fromKey: string, toKey: string) => {
  if (primaryKey.length !== 2) return false;
  if (!primaryKey.includes(fromKey)) return false;

  return primaryKey.includes(toKey);
};

export class SqlDialect<T extends Table, R extends TableRelations> {
  public readonly name;
  private builder: DialectQueryBuilder<T, R>;
  private parser;
  // Related dialects keep their own row and column caches, so each is built once.
  private related = new Map<Table, SqlDialect<Table, TableRelations>>();

  public constructor(input: CreateDialectInput<T, R>) {
    this.name = input.spec.name;
    this.parser = new RowParser(input.spec);
    this.builder = new DialectQueryBuilder(input);
  }

  public async findMany<const TOptions extends FindManyOptions<T, R>>(
    sql: SqlExecutor,
    options?: TOptions,
    scope?: QueryScope,
  ) {
    const query = this.builder.buildFindMany(options, scope);
    const rows = await this.executeQuery(sql, query);

    if (options?.take !== undefined) {
      if (options.take < 0) {
        rows.reverse();
      }
    }

    return rows;
  }

  public async findFirst<const TOptions extends FindFirstOptions<T, R>>(
    sql: SqlExecutor,
    options?: TOptions,
    scope?: QueryScope,
  ) {
    const query = this.builder.buildFindFirst(options, scope);
    const [row] = await this.executeQuery(sql, query);

    return row ?? null;
  }

  public async findUnique<const TOptions extends FindUniqueOptions<T, R>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ) {
    const query = this.builder.buildFindUnique(options, scope);
    const [row] = await this.executeQuery(sql, query);

    return row ?? null;
  }

  public async count(
    sql: SqlExecutor,
    options?: CountOptions<T, R>,
    scope?: QueryScope,
  ) {
    const query = this.builder.buildCount(options, scope);
    const [row] = await this.executeRaw(sql, query);

    return Number(row?.count ?? 0);
  }

  public async aggregate<const TOptions extends AggregateOptions<T, R>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ) {
    const query = this.builder.buildAggregate(options, scope);
    const [row] = await this.executeRaw(sql, query);

    return this.shapeAggregate(row ?? {}, query.fields);
  }

  public async groupBy<const TOptions extends GroupByOptions<T, R>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ) {
    const query = this.builder.buildGroupBy(options, scope);
    const rows = await this.executeRaw(sql, query);

    return rows.map((row) => this.shapeGroup(row, query));
  }

  public async create<const TOptions extends CreateOptions<T, R>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ) {
    if (this.hasRelationWrites(options.data)) {
      return this.withRelationWrites(sql, options, scope, (tx, data) => {
        const query = this.builder.buildCreate({
          data,
          select: this.allColumns(),
        } as CreateOptions<T, R>);

        return this.executeOne(tx, query, "insert");
      });
    }

    const query = this.builder.buildCreate(options, scope);

    return this.executeOne(sql, query, "insert");
  }

  public async createMany(sql: SqlExecutor, options: CreateManyOptions<T>) {
    if (!options.data.length) {
      return [];
    }

    const query = this.builder.buildCreateMany(options);

    return this.executeQuery(sql, query);
  }

  public async upsert<const TOptions extends UpsertOptions<T, R>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ) {
    const query = this.builder.buildUpsert(options, scope);
    const [row] = await this.executeQuery(sql, query);

    // DO UPDATE skips a conflicting row that the rest of where or the scope excludes.
    if (!row) {
      throw new Error(
        `Upsert on table ${this.builder.table.sqlName} conflicts with a row its where or scope excludes`,
      );
    }

    return row;
  }

  public async update<const TOptions extends UpdateOptions<T, R>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ) {
    if (this.hasRelationWrites(options.data)) {
      return this.withRelationWrites(sql, options, scope, async (tx, data) => {
        if (!Object.keys(data).length) {
          return this.findExisting(
            tx,
            options.where,
            { select: this.allColumns() },
            scope,
          );
        }

        const query = this.builder.buildUpdate(
          {
            where: options.where,
            data,
            select: this.allColumns(),
          } as UpdateOptions<T, R>,
          scope,
        );

        return this.executeOne(tx, query, "update");
      });
    }

    const query = this.builder.buildUpdate(options, scope);

    return this.executeOne(sql, query, "update");
  }

  public async updateMany(
    sql: SqlExecutor,
    options: UpdateManyOptions<T, R>,
    scope?: QueryScope,
  ) {
    const query = this.builder.buildUpdateMany(options, scope);

    return this.executeQuery(sql, query);
  }

  public async delete<const TOptions extends DeleteOptions<T, R>>(
    sql: SqlExecutor,
    options: TOptions,
    scope?: QueryScope,
  ) {
    const query = this.builder.buildDelete(options, scope);

    return this.executeOne(sql, query, "delete");
  }

  public async deleteMany(
    sql: SqlExecutor,
    options: DeleteManyOptions<T, R>,
    scope?: QueryScope,
  ) {
    const query = this.builder.buildDeleteMany(options, scope);

    return this.executeQuery(sql, query);
  }

  private shapeGroup(row: Row, query: AggregateQuery) {
    const group: Row = {};

    for (const [index, key] of query.by.entries()) {
      const column = this.builder.table.columns[key];

      if (!column) continue;

      group[key] = this.parser.coerceValue(column, row[`by${index}`]);
    }

    return { ...group, ...this.shapeAggregate(row, query.fields) };
  }

  private shapeAggregate(row: Row, fields: AggregateField[]) {
    const result: Record<string, unknown> = {};

    for (const field of fields) {
      const value = this.aggregateValue(field, row[field.alias]);

      if (field.key === "*") {
        result[field.operation] = value;
        continue;
      }

      const bucket = (result[field.operation] ?? {}) as Row;

      bucket[field.key] = value;
      result[field.operation] = bucket;
    }

    return result;
  }

  private aggregateValue(field: AggregateField, value: unknown) {
    if (field.operation === "_count") return Number(value ?? 0);
    if (value === null) return null;
    if (value === undefined) return null;
    if (!COLUMN_VALUE_AGGREGATES.has(field.operation)) return Number(value);
    if (!field.column) return value;

    return this.parser.coerceValue(field.column, value);
  }

  private hasRelationWrites(data: object) {
    return Object.keys(data).some((key) => key in this.builder.relations);
  }

  private async withRelationWrites(
    sql: SqlExecutor,
    options: RelationWriteOptions<T, R>,
    scope: QueryScope | undefined,
    write: (tx: SqlTransaction, data: Row) => Promise<Row>,
  ) {
    const run = async (tx: SqlTransaction) => {
      const data: Row = {};
      const toManyWrites: Array<[Relation, HasManyWriteInput]> = [];

      for (const [key, value] of Object.entries(options.data as Row)) {
        const relation = this.builder.relations[key];

        if (!relation) {
          data[key] = value;
          continue;
        }

        if (value === undefined) continue;

        if (relation._type !== "hasOne") {
          toManyWrites.push([relation, value as HasManyWriteInput]);
          continue;
        }

        await this.applyHasOneWrite(
          tx,
          relation,
          value as HasOneWriteInput,
          data,
          scope,
        );
      }

      const row = await write(tx, data);

      for (const [relation, input] of toManyWrites) {
        if (relation._type === "manyToMany") {
          await this.applyManyToManyWrite(tx, relation, input, row, scope);
          continue;
        }

        await this.applyHasManyWrite(tx, relation, input, row, scope);
      }

      return this.findExisting(
        tx,
        this.primaryKeyWhere(row),
        { select: options.select, include: options.include },
        scope,
      );
    };

    if ("savepoint" in sql) {
      return sql.savepoint(run);
    }

    return this.builder.spec.begin(sql, run);
  }

  private primaryKeyWhere(row: Row) {
    const where: Row = {};

    for (const key of primaryKeysOf(this.builder.table)) {
      where[key] = row[key];
    }

    return where;
  }

  private async applyHasOneWrite(
    tx: SqlExecutor,
    relation: HasOne<Table>,
    input: HasOneWriteInput,
    data: Row,
    scope: QueryScope | undefined,
  ) {
    const link = foreignKeyResolver.resolveHasOne({
      sourceTable: this.builder.table,
      relationTable: relation._table,
      relationForeignKey: relation._foreignKey,
    });

    if (input.disconnect) {
      data[relation._foreignKey] = null;
    }

    if (input.connect) {
      const related = this.relatedDialect(relation._table);
      const target = await related.findExisting(
        tx,
        input.connect,
        { select: related.allColumns() },
        scope,
      );

      data[relation._foreignKey] =
        target[columnKey(relation._table, link.target)];
    }
  }

  private async applyHasManyWrite(
    tx: SqlExecutor,
    relation: Relation,
    input: HasManyWriteInput,
    row: Row,
    scope: QueryScope | undefined,
  ) {
    const table = this.builder.table;
    const link = foreignKeyResolver.resolveHasMany(table, relation._table);
    const related = this.relatedDialect(relation._table);
    const foreignKey = columnKey(relation._table, link.fk);
    const parentValue = row[columnKey(table, link.source)];

    for (const where of input.connect ?? []) {
      await related.update(
        tx,
        {
          where,
          data: { [foreignKey]: parentValue },
        } as UpdateOptions<Table, TableRelations>,
        scope,
      );
    }

    for (const where of input.disconnect ?? []) {
      await related.update(
        tx,
        {
          where: { ...where, [foreignKey]: parentValue },
          data: { [foreignKey]: null },
        } as UpdateOptions<Table, TableRelations>,
        scope,
      );
    }
  }

  private async applyManyToManyWrite(
    tx: SqlExecutor,
    relation: ManyToMany<Table>,
    input: HasManyWriteInput,
    row: Row,
    scope: QueryScope | undefined,
  ) {
    const table = this.builder.table;
    const link = foreignKeyResolver.resolveManyToMany(table, relation);
    const through = this.relatedDialect(link.through);
    const related = this.relatedDialect(relation._table);
    const fromKey = columnKey(link.through, link.fromColumn);
    const toKey = columnKey(link.through, link.toColumn);
    const targetKey = columnKey(relation._table, link.targetColumn);
    const parentValue = row[columnKey(table, link.sourceColumn)];

    const targetSelect: Record<string, true> = { [targetKey]: true };
    const linkTo = async (where: Row) => {
      const target = await related.findExisting(
        tx,
        where,
        { select: targetSelect },
        scope,
      );

      return { [fromKey]: parentValue, [toKey]: target[targetKey] };
    };

    if (input.set) {
      const clear: Row = { [fromKey]: parentValue };

      // Under a scope, set only replaces links to targets the caller can see.
      if (scope?.(relation._table)) {
        const links = await through.findMany(
          tx,
          { where: clear, select: { [toKey]: true } },
          scope,
        );
        const visible = await related.findMany(
          tx,
          {
            where: { [targetKey]: { in: links.map((link) => link[toKey]) } },
            select: targetSelect,
          },
          scope,
        );

        clear[toKey] = { in: visible.map((target) => target[targetKey]) };
      }

      await through.deleteMany(tx, { where: clear }, scope);
    }

    // A join table keyed by both links upserts, so concurrent connects cannot race.
    const keyed = isLinkKey(keyColumnsOf(link.through), fromKey, toKey);

    for (const where of [...(input.set ?? []), ...(input.connect ?? [])]) {
      const joinRow = await linkTo(where);

      // Existence checks skip the scope so a link it hides is not read as missing and inserted twice.
      if (keyed) {
        await through.upsert(tx, {
          where: joinRow,
          create: joinRow,
          update: {},
        } as UpsertOptions<Table, TableRelations>);
        continue;
      }

      const existing = await through.findFirst(tx, { where: joinRow });

      if (existing) continue;

      await through.create(tx, { data: joinRow } as CreateOptions<
        Table,
        TableRelations
      >);
    }

    for (const where of input.disconnect ?? []) {
      await through.deleteMany(tx, { where: await linkTo(where) }, scope);
    }
  }

  // Relation writes need key columns even when the global omit hides them.
  private allColumns() {
    const select: Row = {};

    for (const key of Object.keys(this.builder.table.columns)) {
      select[key] = true;
    }

    return select as TableSelect<T>;
  }

  private relatedDialect(table: Table) {
    const cached = this.related.get(table);

    if (cached) return cached;

    const dialect = new SqlDialect<Table, TableRelations>({
      spec: this.builder.spec,
      table,
      relations: this.builder.tableRelationsMap.get(table) ?? {},
      tableRelationsMap: this.builder.tableRelationsMap,
      omitMap: this.builder.omitMap,
    });

    this.related.set(table, dialect);

    return dialect;
  }

  private async findExisting(
    sql: SqlExecutor,
    where: Row,
    options: Omit<RelationWriteOptions<T, R>, "data"> | undefined,
    scope: QueryScope | undefined,
  ) {
    const row = await this.findUnique(
      sql,
      { ...options, where } as FindUniqueOptions<T, R>,
      scope,
    );

    if (!row) {
      throw new Error(
        `Record not found on table ${this.builder.table.sqlName} for ${JSON.stringify(where)}`,
      );
    }

    return row;
  }

  private async executeRaw(sql: SqlExecutor, query: ReturningQuery) {
    await this.builder.spec.prepareConnection?.(sql);

    return sql.unsafe(query.statement, query.params);
  }

  private async executeQuery(sql: SqlExecutor, query: ReturningQuery) {
    await this.builder.spec.prepareConnection?.(sql);

    return this.parser.executeQuery(sql, this.builder.table, query);
  }

  private async executeOne(
    sql: SqlExecutor,
    query: ReturningQuery,
    operation: string,
  ) {
    const [row] = await this.executeQuery(sql, query);

    if (!row) {
      throw new Error(
        `Record not found after ${operation} on table ${this.builder.table.sqlName}`,
      );
    }

    return row;
  }
}
