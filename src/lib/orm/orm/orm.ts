import { toSqlClient } from "../client/index.js";
import type {
  SqlClient,
  SqlExecutor,
  SqlTransaction,
} from "../client/types.js";
import { getDialectSpec } from "../dialect/index.js";
import type { Table } from "../table/types.js";
import { pickGlobalHooks } from "./hook-runner.js";
import { TableClientImpl } from "./table-client.js";
import type {
  CreateOrmOptions,
  ObjectEntries,
  OrmClient,
  OrmTableClients,
  RelationsFor,
  StringKeyOf,
  TableClient,
  TableRelations,
  TableRelationsFor,
  TransactionClient,
} from "./types.js";

export class Orm<T extends Record<string, Table>, R extends RelationsFor<T>> {
  public readonly $raw: SqlClient;
  private options: CreateOrmOptions<T, R>;
  private tableRelationsMap = new Map<Table, TableRelations>();

  public constructor(options: CreateOrmOptions<T, R>) {
    this.options = options;

    this.$raw = toSqlClient(options.client);
  }

  public buildClient(): OrmClient<T, R> {
    const tableClients = this.buildTableClients(this.$raw);
    const transaction = this.buildTransaction();

    const client = {
      ...tableClients,
      $raw: this.$raw,
      $config: {
        adapter: this.$raw.adapter,
        tables: this.options.tables,
      },
      $transaction: transaction,
      $ping: () => this.ping(),
    };

    return client;
  }

  private buildTableClients(sql: SqlExecutor): OrmTableClients<T, R> {
    const clients = Object.create(null);

    for (const entry of this.toObjectEntries(this.options.tables)) {
      this.setTableClient(clients, sql, entry[0], entry[1]);
    }

    return clients;
  }

  private setTableClient<K extends StringKeyOf<T>>(
    clients: Record<K, TableClient<T[K], TableRelationsFor<R, K>>>,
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
      globalHooks,
      tableHooks: this.options.hooks?.tables?.[tableName],
    });
  }

  private buildTransaction() {
    return async <TResult>(
      callback: (tx: TransactionClient<T, R>) => Promise<TResult>,
    ): Promise<TResult> => {
      const run = async (txSql: SqlTransaction) => {
        const txTableClients = this.buildTableClients(txSql);
        const txClient: TransactionClient<T, R> = {
          ...txTableClients,
          $raw: txSql,
        };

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
>(
  options: CreateOrmOptions<T, R>,
) => new Orm(options).buildClient();
