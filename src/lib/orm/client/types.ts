import type { Adapter } from "../dialect/types.js";

export type SqlRow = Record<string, unknown>;

export type SqlTransactionFn<T> = (tx: SqlTransaction) => Promise<T>;

export type SqlTransaction = {
  unsafe(text: string, params?: unknown[]): Promise<SqlRow[]>;
  savepoint<T>(fn: SqlTransactionFn<T>): Promise<T>;
};

export type SqlClient = {
  adapter: Adapter;
  unsafe(text: string, params?: unknown[]): Promise<SqlRow[]>;
  begin<T>(fn: SqlTransactionFn<T>): Promise<T>;
  close(): Promise<void>;
};

export type SqlExecutor = SqlClient | SqlTransaction;

export type SqlQuery = (text: string, params?: unknown[]) => Promise<SqlRow[]>;

// Shared by Bun.SQL and postgres.js transactions.
export type NativeSqlTransaction = {
  unsafe(text: string, params?: unknown[]): Promise<SqlRow[]>;
  savepoint(fn: NativeTransactionCallback): Promise<unknown>;
};

// `unknown` lets each driver's own transaction type satisfy the callback;
// the wrappers read it as NativeSqlTransaction.
export type NativeTransactionCallback = (tx: unknown) => Promise<unknown>;

export type BunSqlOptions = {
  adapter?: string;
};

export type BunSqlClient = {
  options: BunSqlOptions;
  unsafe(text: string, params?: unknown[]): Promise<SqlRow[]>;
  begin(fn: NativeTransactionCallback): Promise<unknown>;
  begin(mode: string, fn: NativeTransactionCallback): Promise<unknown>;
  close(): Promise<void>;
};

export type PostgresJsClient = {
  unsafe(text: string, params?: unknown[]): Promise<SqlRow[]>;
  begin(fn: NativeTransactionCallback): Promise<unknown>;
  end(): Promise<void>;
};

export type PgQueryResult = {
  rows: SqlRow[];
};

export type PgPoolClient = {
  query(text: string, values?: unknown[]): Promise<PgQueryResult>;
  release(destroy?: boolean): void;
};

export type PgPool = {
  connect(): Promise<PgPoolClient>;
  query(text: string, values?: unknown[]): Promise<PgQueryResult>;
  end(): Promise<void>;
};

export type NodeSqliteStatement = {
  all(...params: unknown[]): SqlRow[];
};

export type NodeSqliteDatabase = {
  prepare(text: string): NodeSqliteStatement;
  exec(text: string): void;
  close(): void;
};

export type OrmClientInput = SqlClient | BunSqlClient;
