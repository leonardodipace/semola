import type { Column } from "../column/types.js";
import type { ManyToMany } from "../orm/types.js";
import type { Table } from "../table/types.js";
import { primaryKeysOf } from "./sql-helpers.js";
import type {
  HasManyCandidate,
  HasOneCandidate,
  ManyToManyLink,
  ResolveHasOneForeignKeyColumnInput,
} from "./types.js";

export class ForeignKeyResolver {
  public resolveHasMany(sourceTable: Table, targetTable: Table) {
    const sourceColumnValues = Object.values(sourceTable.columns);
    const candidates: HasManyCandidate[] = [];

    for (const [, column] of Object.entries(targetTable.columns)) {
      if (!column.references) continue;

      const getReferencedColumn = column.references.tableColumn;

      if (!getReferencedColumn) continue;

      const referencedColumn = getReferencedColumn();
      const referencesSourceColumn = sourceColumnValues.some((sourceCol) => {
        return sourceCol === referencedColumn;
      });

      if (referencesSourceColumn) {
        candidates.push({ fk: column, source: referencedColumn });
      }
    }

    if (candidates.length > 1) {
      throw new Error(
        `Ambiguous hasMany foreign key from ${targetTable.sqlName} to ${sourceTable.sqlName}`,
      );
    }

    const [candidate] = candidates;

    if (!candidate) {
      throw new Error(
        `Missing hasMany foreign key from ${targetTable.sqlName} to ${sourceTable.sqlName}`,
      );
    }

    return candidate;
  }

  public resolveHasOne(input: ResolveHasOneForeignKeyColumnInput) {
    const { sourceTable, relationTable, relationForeignKey } = input;
    const localForeignKey = sourceTable.columns[relationForeignKey];

    if (!localForeignKey) {
      throw new Error(
        `Missing hasOne foreign key column ${relationForeignKey} on ${sourceTable.sqlName}`,
      );
    }

    if (!localForeignKey.references?.tableColumn) {
      throw new Error(
        `Column ${relationForeignKey} on ${sourceTable.sqlName} is not a foreign key - call .references() on it`,
      );
    }

    const referencedColumn = localForeignKey.references.tableColumn();
    const relationColumns = Object.values(relationTable.columns);
    const referencesRelationTable = relationColumns.some((column) => {
      return column === referencedColumn;
    });

    if (!referencesRelationTable) {
      throw new Error(
        `Column ${relationForeignKey} on ${sourceTable.sqlName} does not reference ${relationTable.sqlName}`,
      );
    }

    const result: HasOneCandidate = {
      localForeignKey,
      target: referencedColumn,
    };

    return result;
  }

  public resolveManyToMany(sourceTable: Table, relation: ManyToMany<Table>) {
    const through = relation._through;

    if (relation._from === relation._to) {
      throw new Error(
        `Many-to-many on ${through.sqlName} needs different from and to columns`,
      );
    }

    const fromColumn = this.joinColumn(through, relation._from);
    const toColumn = this.joinColumn(through, relation._to);
    const link: ManyToManyLink = {
      through,
      fromColumn,
      toColumn,
      sourceColumn: this.referencedColumn(through, fromColumn, sourceTable),
      targetColumn: this.referencedColumn(through, toColumn, relation._table),
    };

    return link;
  }

  private joinColumn(through: Table, key: string) {
    const column = through.columns[key];

    if (!column) {
      throw new Error(`Missing join column ${key} on ${through.sqlName}`);
    }

    return column;
  }

  // Join columns without .references() point at the table's single primary key.
  private referencedColumn(through: Table, joinColumn: Column, table: Table) {
    const referenced = joinColumn.references?.tableColumn?.();

    if (!referenced) {
      const [key, ...otherKeys] = primaryKeysOf(table);

      if (key === undefined) {
        throw new Error(
          `Join column ${through.sqlName}.${joinColumn.sqlName} needs .references() because ${table.sqlName} has no primary key`,
        );
      }

      if (otherKeys.length > 0) {
        throw new Error(
          `Join column ${through.sqlName}.${joinColumn.sqlName} needs .references() because ${table.sqlName} has a composite primary key`,
        );
      }

      const primaryKey = table.columns[key];

      if (!primaryKey) {
        throw new Error(`Missing primary key ${key} on ${table.sqlName}`);
      }

      return primaryKey;
    }

    const column = Object.values(table.columns).find((candidate) => {
      return candidate === referenced;
    });

    if (!column) {
      throw new Error(
        `Join column ${through.sqlName}.${joinColumn.sqlName} does not reference ${table.sqlName}`,
      );
    }

    return column;
  }
}

export const foreignKeyResolver = new ForeignKeyResolver();
