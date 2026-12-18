import type { Check, CheckSnapshot } from "../checks/types.js";
import type { ArrayElement, Column } from "../column/types.js";
import { MigrationError } from "../errors.js";
import type { Index, IndexSnapshot } from "../indexes/types.js";
import type { Table } from "../table/types.js";
import type {
  ColumnElementSnapshot,
  ColumnSnapshot,
  SchemaSnapshot,
  TableSnapshot,
} from "./types.js";

const findReferencedColumn = (
  tables: Record<string, Table>,
  referenced: { sqlName: string },
) => {
  for (const table of Object.values(tables)) {
    for (const column of Object.values(table.columns)) {
      if (column === referenced) {
        return {
          table: table.sqlName,
          column: column.sqlName,
        };
      }
    }
  }

  return undefined;
};

const snapshotElement = (element: ArrayElement) => {
  const snapshot: ColumnElementSnapshot = { type: element.type };

  if (element.sqlType) snapshot.sqlType = element.sqlType;
  if (element.precision !== undefined) snapshot.precision = element.precision;
  if (element.pgType) snapshot.pgType = element.pgType;
  if (element.enumValues) snapshot.enumValues = [...element.enumValues];

  return snapshot;
};

const snapshotColumn = (
  column: Column,
  tableName: string,
  tables: Record<string, Table>,
  inCompositeKey: boolean,
) => {
  const snapshot: ColumnSnapshot = {
    name: column.sqlName,
    type: column.type,
    isNullable: column._meta.isNullable,
    isPrimaryKey: column._meta.isPrimaryKey,
    isUnique: column._meta.isUnique,
  };

  if (inCompositeKey) {
    snapshot.isPrimaryKey = true;
    snapshot.isNullable = false;
  }

  if (column.sqlType) {
    snapshot.sqlType = column.sqlType;
  }

  if (column.precision !== undefined) {
    snapshot.precision = column.precision;
  }

  if (column.type === "enum") {
    if (column.pgType) snapshot.pgType = column.pgType;
  }

  if (column.type === "array") {
    if (column.element) snapshot.element = snapshotElement(column.element);
  }

  if (column._meta.dbDefault !== undefined) {
    snapshot.dbDefault = column._meta.dbDefault;
  }

  if (column.type === "enum" && column.enumValues) {
    snapshot.enumValues = [...column.enumValues];
  }

  if (column.references?.tableColumn) {
    const referenced = findReferencedColumn(
      tables,
      column.references.tableColumn(),
    );

    if (!referenced) {
      throw new MigrationError(
        `Column ${tableName}.${column.sqlName} references a column that is not in createOrm({ tables })`,
      );
    }

    snapshot.references = referenced;
  }

  return snapshot;
};

const assertForeignKeyTypes = (tables: Record<string, TableSnapshot>) => {
  for (const table of Object.values(tables)) {
    for (const column of Object.values(table.columns)) {
      if (!column.references) continue;

      const target = tables[column.references.table];

      if (!target) continue;

      const referenced = target.columns[column.references.column];

      if (!referenced) continue;

      if (column.type === referenced.type) {
        if (column.sqlType === referenced.sqlType) continue;
      }

      throw new MigrationError(
        `Column ${table.name}.${column.name} type ${column.sqlType ?? column.type} does not match referenced ${column.references.table}.${column.references.column} type ${referenced.sqlType ?? referenced.type}`,
      );
    }
  }
};

const snapshotIndex = (index: Index, table: Table) => {
  const columnSqlNames = new Set(
    Object.values(table.columns).map((column) => column.sqlName),
  );
  const columns: string[] = [];

  for (const column of index.columns) {
    if (!columnSqlNames.has(column.sqlName)) {
      throw new MigrationError(
        `Index ${index.sqlName} references column ${column.sqlName} which is not on table ${table.sqlName}`,
      );
    }

    columns.push(column.sqlName);
  }

  if (columns.length === 0) {
    throw new MigrationError(
      `Index ${index.sqlName} on table ${table.sqlName} requires at least one column`,
    );
  }

  const snapshot: IndexSnapshot = {
    name: index.sqlName,
    table: table.sqlName,
    columns,
    unique: index.unique,
  };

  if (index.where !== undefined) {
    if (typeof index.where !== "string") {
      throw new MigrationError(
        `Index ${index.sqlName} on table ${table.sqlName} has invalid where clause`,
      );
    }

    snapshot.where = index.where;
  }

  return snapshot;
};

const snapshotCheck = (check: Check, table: Table) => {
  const columnSqlNames = new Set(
    Object.values(table.columns).map((column) => column.sqlName),
  );
  const columns: string[] = [];

  for (const column of check.columns) {
    if (!columnSqlNames.has(column.sqlName)) {
      throw new MigrationError(
        `Check ${check.sqlName} references column ${column.sqlName} which is not on table ${table.sqlName}`,
      );
    }

    columns.push(column.sqlName);
  }

  if (columns.length === 0) {
    throw new MigrationError(
      `Check ${check.sqlName} on table ${table.sqlName} requires at least one column`,
    );
  }

  if (typeof check.expression !== "string") {
    throw new MigrationError(
      `Check ${check.sqlName} on table ${table.sqlName} has invalid expression`,
    );
  }

  if (!check.expression.trim()) {
    throw new MigrationError(
      `Check ${check.sqlName} on table ${table.sqlName} has invalid expression`,
    );
  }

  return {
    name: check.sqlName,
    table: table.sqlName,
    expression: check.expression,
    columns,
  } satisfies CheckSnapshot;
};

const collectEnumType = (
  found: Map<string, string[]>,
  pgType: string | undefined,
  values: string[] | undefined,
) => {
  if (!pgType) return;

  const next = values ?? [];
  const existing = found.get(pgType);

  if (!existing) {
    found.set(pgType, next);
    return;
  }

  if (existing.join("\0") === next.join("\0")) return;

  throw new MigrationError(
    `Enum type ${pgType} is declared with different values on different columns`,
  );
};

export const enumTypesOf = (tables: Record<string, TableSnapshot>) => {
  const found = new Map<string, string[]>();

  for (const table of Object.values(tables)) {
    for (const column of Object.values(table.columns)) {
      collectEnumType(found, column.pgType, column.enumValues);
      collectEnumType(
        found,
        column.element?.pgType,
        column.element?.enumValues,
      );
    }
  }

  return found;
};

const assertUniqueIndexNames = (tables: Record<string, TableSnapshot>) => {
  const seen = new Map<string, string>();

  for (const table of Object.values(tables)) {
    for (const index of Object.values(table.indexes)) {
      const existing = seen.get(index.name);

      if (existing) {
        throw new MigrationError(
          `Duplicate index name ${index.name} on tables ${existing} and ${table.name}`,
        );
      }

      seen.set(index.name, table.name);
    }
  }
};

const snapshotTable = (table: Table, tables: Record<string, Table>) => {
  const columns: Record<string, ColumnSnapshot> = {};
  const compositeKey = new Set(table.primaryKey ?? []);

  for (const [key, column] of Object.entries(table.columns)) {
    columns[column.sqlName] = snapshotColumn(
      column,
      table.sqlName,
      tables,
      compositeKey.has(key),
    );
  }

  const indexes: Record<string, IndexSnapshot> = {};

  if (table.indexes) {
    for (const index of table.indexes) {
      if (indexes[index.sqlName]) {
        throw new MigrationError(
          `Duplicate index name ${index.sqlName} on table ${table.sqlName}`,
        );
      }

      indexes[index.sqlName] = snapshotIndex(index, table);
    }
  }

  const checks: Record<string, CheckSnapshot> = {};

  if (table.checks) {
    for (const check of table.checks) {
      if (checks[check.sqlName]) {
        throw new MigrationError(
          `Duplicate check name ${check.sqlName} on table ${table.sqlName}`,
        );
      }

      checks[check.sqlName] = snapshotCheck(check, table);
    }
  }

  return {
    name: table.sqlName,
    columns,
    indexes,
    checks,
  };
};

export const snapshotSchema = (tables: Record<string, Table>) => {
  const result: Record<string, TableSnapshot> = {};
  const unmanaged: Record<string, TableSnapshot> = {};

  for (const table of Object.values(tables)) {
    // Tables owned by another migration tool stay queryable but never get DDL.
    if (table.managed === false) {
      unmanaged[table.sqlName] = snapshotTable(table, tables);
      continue;
    }

    result[table.sqlName] = snapshotTable(table, tables);
  }

  assertForeignKeyTypes(result);
  assertUniqueIndexNames(result);
  // Throws when one enum type is declared with different values.
  enumTypesOf(result);

  const snapshot: SchemaSnapshot = { tables: result };

  const unmanagedNames = Object.keys(unmanaged).sort();
  const unmanagedEnums = [...enumTypesOf(unmanaged).keys()].sort();

  if (unmanagedNames.length) snapshot.unmanaged = unmanagedNames;

  if (unmanagedEnums.length) snapshot.unmanagedEnums = unmanagedEnums;

  return snapshot;
};

// A table switched to managed: false must not read as dropped.
export const withoutUnmanaged = (
  schema: SchemaSnapshot,
  unmanaged: string[] = [],
) => {
  const tables = { ...schema.tables };

  for (const name of unmanaged) {
    delete tables[name];
  }

  return { ...schema, tables };
};

export const emptySchema = () => {
  const schema: SchemaSnapshot = { tables: {} };

  return schema;
};
