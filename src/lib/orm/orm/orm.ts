import { toSqlClient } from "../client/index.js";
import type {
  SqlClient,
  SqlExecutor,
  SqlTransaction,
} from "../client/types.js";
import { getDialectSpec } from "../dialect/index.js";
import { isPlainObject } from "../dialect/where-builder.js";
import { OrmError } from "../errors.js";
import type { Table } from "../table/types.js";
import { pickGlobalHooks } from "./hook-runner.js";
import { TableClientImpl } from "./table-client.js";
import type {
  CreateOrmOptions,
  ObjectEntries,
  OmitConfig,
  OrmClient,
  OrmTableClients,
  QueryScope,
  RelationsFor,
  ScopedClient,
  ScopeRules,
  StringKeyOf,
  TableRelations,
  TableRelationsFor,
  TransactionClient,
} from "./types.js";

// Where builders skip undefined values, so a missing context field would silently drop the filter.
const findUndefinedPath = (
  value: unknown,
  path: string,
): string | undefined => {
  if (value === undefined) return path;

  if (!Array.isArray(value)) {
    if (!isPlainObject(value)) return undefined;
  }

  for (const [key, item] of Object.entries(value as object)) {
    const found = findUndefinedPath(item, `${path}.${key}`);

    if (found) return found;
  }

  return undefined;
};

export class Orm<
  T extends Record<string, Table>,
  R extends RelationsFor<T>,
  TOmit extends OmitConfig<T>,
> {
  public readonly $raw: SqlClient;
  private options: CreateOrmOptions<T, R, TOmit>;
  private tableRelationsMap = new Map<Table, TableRelations>();
  private omitMap = new Map<Table, ReadonlySet<string>>();

  public constructor(options: CreateOrmOptions<T, R, TOmit>) {
    this.options = options;

    this.$raw = toSqlClient(options.client);
    this.buildOmitMap();
  }

  public buildClient(): OrmClient<T, R, TOmit> {
    const tableClients = this.buildTableClients(this.$raw);

    const client = {
      ...tableClients,
      $raw: this.$raw,
      $config: {
        adapter: this.$raw.adapter,
        tables: this.options.tables,
      },
      $transaction: this.buildTransaction(),
      $scope: <TContext>(rules: ScopeRules<T, R, TContext>) => {
        const scopeFor = this.buildScopeFactory(rules);

        return (context: TContext) => {
          return this.buildScopedClient(tableClients, scopeFor(context));
        };
      },
      $ping: () => this.ping(),
    };

    // @ts-expect-error TableClientImpl is the runtime shape of TableClient with omit-aware result types
    return client;
  }

  private buildScopedClient(
    tableClients: OrmTableClients<T, R>,
    scope: QueryScope,
  ): ScopedClient<T, R, TOmit> {
    const client = {
      ...this.scopeTableClients(tableClients, scope),
      $transaction: this.buildTransaction(scope),
    };

    // @ts-expect-error TableClientImpl is the runtime shape of TableClient with omit-aware result types
    return client;
  }

  private scopeTableClients(
    tableClients: OrmTableClients<T, R>,
    scope: QueryScope,
  ) {
    const scoped: Record<string, unknown> = Object.create(null);

    for (const [tableName, tableClient] of Object.entries(tableClients)) {
      scoped[tableName] = (
        tableClient as TableClientImpl<Table, TableRelations>
      ).withScope(scope);
    }

    return scoped as OrmTableClients<T, R>;
  }

  private buildScopeFactory<TContext>(rules: ScopeRules<T, R, TContext>) {
    const tables = new Map<string, Table>();

    for (const tableName of Object.keys(rules)) {
      const table = this.options.tables[tableName];

      if (!table) {
        throw new OrmError(`Unknown table ${tableName} in $scope`);
      }

      tables.set(tableName, table);
    }

    // Rules run once here, so later changes to the context object cannot move the scope.
    return (context: TContext) => {
      const resolved = new Map<Table, Record<string, unknown>>();

      for (const [tableName, table] of tables) {
        const where: unknown = rules[tableName]?.(context);

        if (!isPlainObject(where)) {
          throw new OrmError(
            `$scope rule for ${tableName} must return a where object`,
          );
        }

        const undefinedPath = findUndefinedPath(where, tableName);

        if (undefinedPath) {
          throw new OrmError(
            `$scope rule returned undefined at ${undefinedPath}`,
          );
        }

        // A copy, so arrays or objects shared with the context cannot widen it later.
        resolved.set(table, structuredClone(where) as Record<string, unknown>);
      }

      const scope: QueryScope = (table) => resolved.get(table);

      return scope;
    };
  }

  private buildOmitMap() {
    for (const [tableName, columns] of Object.entries(
      this.options.omit ?? {},
    )) {
      const table = this.options.tables[tableName];

      if (!table) {
        throw new OrmError(`Unknown table ${tableName} in omit`);
      }

      const omitted = new Set<string>();

      for (const [key, enabled] of Object.entries(columns ?? {})) {
        if (!(key in table.columns)) {
          throw new OrmError(`Unknown column ${key} on ${tableName} in omit`);
        }

        if (enabled) omitted.add(key);
      }

      if (omitted.size === Object.keys(table.columns).length) {
        throw new OrmError(`omit leaves no columns on ${tableName}`);
      }

      this.omitMap.set(table, omitted);
    }
  }

  private buildTableClients(sql: SqlExecutor): OrmTableClients<T, R> {
    const clients = Object.create(null);

    for (const entry of this.toObjectEntries(this.options.tables)) {
      this.setTableClient(clients, sql, entry[0], entry[1]);
    }

    return clients;
  }

  private setTableClient<K extends StringKeyOf<T>>(
    clients: OrmTableClients<T, R>,
    sql: SqlExecutor,
    tableName: K,
    table: T[K],
  ) {
    const tableRelations = this.getTableRelations(tableName);
    let globalHooks: ReturnType<typeof pickGlobalHooks> | undefined;

    if (this.options.hooks) {
      globalHooks = pickGlobalHooks(this.options.hooks);
    }

    this.tableRelationsMap.set(table, tableRelations);
    clients[tableName] = new TableClientImpl<T[K], TableRelationsFor<R, K>>({
      sql,
      tableName,
      table,
      adapter: this.$raw.adapter,
      // @ts-expect-error TableRelationsFor and NonNullable<R[K]> are equivalent here
      relations: tableRelations,
      tableRelationsMap: this.tableRelationsMap,
      omitMap: this.omitMap,
      globalHooks,
      tableHooks: this.options.hooks?.tables?.[tableName],
    });
  }

  private buildTransaction(scope?: QueryScope) {
    return async <TResult>(
      callback: (tx: TransactionClient<T, R, TOmit>) => Promise<TResult>,
    ): Promise<TResult> => {
      const run = async (txSql: SqlTransaction) => {
        let txTableClients = this.buildTableClients(txSql);

        if (scope) {
          txTableClients = this.scopeTableClients(txTableClients, scope);
        }

        // A scoped transaction gets no $raw, which would bypass the scope.
        const txClient: Record<string, unknown> = { ...txTableClients };

        if (!scope) {
          txClient.$raw = txSql;
        }

        // @ts-expect-error TableClientImpl is the runtime shape of TableClient with omit-aware result types
        return await callback(txClient);
      };

      return await getDialectSpec(this.$raw.adapter).begin(this.$raw, run);
    };
  }

  private async ping() {
    await this.$raw.unsafe("SELECT 1");
  }

  private getTableRelations<K extends StringKeyOf<T>>(
    tableName: K,
  ): NonNullable<R[K]> {
    const tableRelations = this.options.relations?.[tableName];

    if (!tableRelations) {
      return Object.create(null);
    }

    return tableRelations;
  }

  private toObjectEntries<TObject extends object>(
    object: TObject,
  ): ObjectEntries<TObject> {
    const result: ObjectEntries<TObject> = [];

    for (const key in object) {
      if (!Object.hasOwn(object, key)) {
        continue;
      }

      result.push([key, object[key]]);
    }

    return result;
  }
}

export const createOrm = <
  const T extends Record<string, Table>,
  const R extends RelationsFor<T>,
  const TOmit extends OmitConfig<T> = Record<never, never>,
>(
  options: CreateOrmOptions<T, R, TOmit>,
) => new Orm(options).buildClient();
