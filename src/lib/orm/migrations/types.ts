import type { CheckSnapshot } from "../checks/types.js";
import type { SqlClient, SqlExecutor } from "../client/types.js";
import type {
  ArrayElementType,
  Column,
  ColumnSqlType,
} from "../column/types.js";
import type { Adapter } from "../dialect/types.js";
import type { IndexSnapshot } from "../indexes/types.js";
import type { Table } from "../table/types.js";

export type ColumnElementSnapshot = {
  type: ArrayElementType;
  sqlType?: ColumnSqlType;
  precision?: number;
  pgType?: string;
  enumValues?: string[];
};

export type ColumnSnapshot = {
  name: string;
  type: Column["type"];
  sqlType?: ColumnSqlType;
  precision?: number;
  // Native Postgres enum type name. Columns without it store enums as checked text.
  pgType?: string;
  element?: ColumnElementSnapshot;
  isNullable: boolean;
  isPrimaryKey: boolean;
  isUnique: boolean;
  dbDefault?: string;
  enumValues?: string[];
  references?: {
    table: string;
    column: string;
  };
};

// The fields that pick a column or array element SQL type.
export type ScalarTypeSnapshot = Pick<
  ColumnSnapshot,
  "type" | "sqlType" | "pgType" | "precision" | "enumValues"
>;

export type TableSnapshot = {
  name: string;
  columns: Record<string, ColumnSnapshot>;
  indexes: Record<string, IndexSnapshot>;
  checks: Record<string, CheckSnapshot>;
};

export type SchemaSnapshot = {
  tables: Record<string, TableSnapshot>;
  // Tables declared with managed: false; migrations never create, change, or drop them.
  unmanaged?: string[];
  // Native enum types those tables use; migrations never create or drop them.
  unmanagedEnums?: string[];
};

export type MigrationOp =
  | { kind: "createTable"; table: TableSnapshot }
  | { kind: "dropTable"; table: TableSnapshot }
  | { kind: "addColumn"; table: string; column: ColumnSnapshot }
  | { kind: "dropColumn"; table: string; column: ColumnSnapshot }
  | {
      kind: "alterColumn";
      table: string;
      from: ColumnSnapshot;
      to: ColumnSnapshot;
    }
  | {
      kind: "recreateTable";
      from: TableSnapshot;
      to: TableSnapshot;
    }
  | { kind: "dropForeignKey"; table: string; column: ColumnSnapshot }
  | { kind: "addForeignKey"; table: string; column: ColumnSnapshot }
  | { kind: "dropPrimaryKey"; table: string }
  | { kind: "addPrimaryKey"; table: string; columns: string[] }
  | {
      kind: "renameTable";
      from: string;
      to: string;
      columns: ColumnSnapshot[];
    }
  | {
      kind: "renameColumn";
      table: string;
      from: string;
      to: string;
      column: ColumnSnapshot;
    }
  | { kind: "createIndex"; index: IndexSnapshot }
  | { kind: "dropIndex"; index: IndexSnapshot }
  | { kind: "createCheck"; check: CheckSnapshot }
  | { kind: "dropCheck"; check: CheckSnapshot }
  | { kind: "createEnum"; name: string; values: string[] }
  | { kind: "addEnumValues"; name: string; values: EnumValueAddition[] }
  | { kind: "dropEnum"; name: string };

export type EnumValueAddition = { value: string; before?: string };

export type RenameQuestion =
  | {
      kind: "table";
      created: string;
      dropped: string[];
    }
  | {
      kind: "column";
      table: string;
      created: string;
      dropped: string[];
    };

export type RenameHandler = (
  question: RenameQuestion,
) => string | undefined | Promise<string | undefined>;

export type OrmConfig = {
  adapter: Adapter;
  tables: Record<string, Table>;
};

export type MigrationDb = {
  $raw: SqlClient;
  $config: OrmConfig;
};

export type LoadedConfig = {
  migrationsDir: string;
  db: MigrationDb;
};

export type RestoreConnection = () => Promise<void>;

export type PreparedConnection = {
  users: number;
  restore: Promise<RestoreConnection>;
};

export type MigrationRenderHelpers = {
  sqlTypeFor: (column: ColumnSnapshot) => string;
  formatDefault: (value: string) => string;
  enumCheckSql: (column: ColumnSnapshot) => string | undefined;
};

export type MigrationDialectSpec = {
  name: Adapter;
  sqlTypes: Record<ColumnSnapshot["type"], string>;
  uuidType: string;
  formatPlaceholder: (index: number) => string;
  formatDefault: (value: string) => string;
  deferCircularForeignKeys: boolean;
  // Postgres has CREATE TYPE ... AS ENUM; elsewhere native enum columns fall back to text.
  nativeEnums: boolean;
  sqlTypeFor?: (column: ColumnSnapshot) => string | undefined;
  normalizeOps?: (
    from: SchemaSnapshot,
    to: SchemaSnapshot,
    ops: MigrationOp[],
  ) => MigrationOp[];
  renderAlterColumn?: (
    table: string,
    from: ColumnSnapshot,
    to: ColumnSnapshot,
    helpers: MigrationRenderHelpers,
  ) => string;
  renderRenameTable?: (
    op: Extract<MigrationOp, { kind: "renameTable" }>,
  ) => string;
  renderRenameColumn?: (
    op: Extract<MigrationOp, { kind: "renameColumn" }>,
  ) => string;
  prepareConnection?: (sql: SqlClient) => Promise<RestoreConnection>;
  assertForeignKeys?: (sql: SqlExecutor) => Promise<void>;
  lockMigrations?: (sql: SqlExecutor) => Promise<void>;
};
