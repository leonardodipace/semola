import { mightThrowSync } from "../../errors/index.js";
import type { SqlExecutor } from "../client/types.js";
import type { ArrayElement, Column } from "../column/types.js";
import { OrmError } from "../errors.js";
import type { Table } from "../table/types.js";
import type {
  CoerceRelationItemsInput,
  CoerceRowInput,
  ColumnCoercion,
  DialectSpec,
  IncludeDescriptor,
  ParseIncludeRowsInput,
  ReturningQuery,
} from "./types.js";

const TIME_ZONE_SUFFIX = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;

// Postgres prints `timestamptz` text with an hour-only offset, which Date cannot parse.
const HOUR_ONLY_OFFSET = /T\d\d:\d\d:\d\d(?:\.\d+)?[+-]\d{2}$/;

const ZONELESS_TIMESTAMP = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?$/;

// Start offsets of each field in "YYYY-MM-DD HH:MM:SS.fff".
const YEAR_AT = 0;
const MONTH_AT = 5;
const DAY_AT = 8;
const HOURS_AT = 11;
const MINUTES_AT = 14;
const SECONDS_AT = 17;
const MILLISECONDS_AT = 20;

const YEAR_DIGITS = 4;
const FIELD_DIGITS = 2;
const MILLISECOND_DIGITS = 3;

const ASCII_ZERO = "0".charCodeAt(0);

// Date.UTC maps years below 100 to 19xx.
const FIRST_FOUR_DIGIT_YEAR = 100;

// Plain number arguments keep this hot path as fast as possible.
const digits = (text: string, start: number, length = FIELD_DIGITS) => {
  let value = 0;

  for (let index = start; index < start + length; index++) {
    value = value * 10 + text.charCodeAt(index) - ASCII_ZERO;
  }

  return value;
};

// A missing or short fraction reads as trailing zeros.
const milliseconds = (text: string) => {
  if (text.length <= MILLISECONDS_AT) return 0;

  const end = MILLISECONDS_AT + MILLISECOND_DIGITS;
  const fraction = text.slice(MILLISECONDS_AT, end);

  return digits(
    fraction.padEnd(MILLISECOND_DIGITS, "0"),
    0,
    MILLISECOND_DIGITS,
  );
};

// Reading digits directly is about twice as fast as Date parsing, and rows hold many dates.
const zonelessToDate = (text: string) => {
  const year = digits(text, YEAR_AT, YEAR_DIGITS);

  if (year < FIRST_FOUR_DIGIT_YEAR) {
    return new Date(`${text.replace(" ", "T")}Z`);
  }

  return new Date(
    Date.UTC(
      year,
      digits(text, MONTH_AT) - 1,
      digits(text, DAY_AT),
      digits(text, HOURS_AT),
      digits(text, MINUTES_AT),
      digits(text, SECONDS_AT),
      milliseconds(text),
    ),
  );
};

const textToDate = (text: string) => {
  const iso = text.replace(" ", "T");

  if (HOUR_ONLY_OFFSET.test(iso)) return new Date(`${iso}:00`);
  if (TIME_ZONE_SUFFIX.test(iso)) return new Date(iso);

  // Timestamps without a zone are written as UTC, so they are read as UTC too.
  return new Date(`${iso}Z`);
};

const toDate = (value: unknown) => {
  if (typeof value === "string") {
    if (ZONELESS_TIMESTAMP.test(value)) return zonelessToDate(value);

    const date = textToDate(value);

    // Postgres prints infinity and BC timestamps in forms Date cannot hold.
    if (Number.isNaN(date.getTime())) {
      throw new OrmError(`Cannot read timestamp "${value}" as a Date`);
    }

    return date;
  }

  if (typeof value === "number") return new Date(value);

  return value;
};

const toNumber = (value: unknown) => {
  if (typeof value === "string") return Number(value);
  if (typeof value === "bigint") return Number(value);

  return value;
};

const toBoolean = (value: unknown) => {
  if (value === null) return value;
  if (value === undefined) return value;
  if (value === "t") return true;
  if (value === "f") return false;

  return Boolean(value);
};

const scalarCoercer = (type: Column["type"]) => {
  if (type === "date") return toDate;
  if (type === "number") return toNumber;
  if (type === "boolean") return toBoolean;

  return undefined;
};

export class RowParser {
  // Tables never change after defineTable, so their coercions are computed once.
  private coercionCache = new WeakMap<Table, ColumnCoercion[]>();

  public constructor(private spec: DialectSpec) {}

  public parseRows(input: ParseIncludeRowsInput) {
    const { table, rows, descriptors } = input;

    for (const row of rows) {
      this.coerceRow({ row, table, descriptors });
    }
  }

  public async executeQuery(
    sql: SqlExecutor,
    table: Table,
    query: ReturningQuery,
  ) {
    const rows = [...(await sql.unsafe(query.statement, query.params))];

    this.parseRows({ table, rows, descriptors: query.includeDescriptors });

    return rows;
  }

  public coerceValue(column: Column, value: unknown) {
    const coerce = this.columnCoercer(column);

    if (!coerce) return value;
    if (value === null) return value;

    return coerce(value);
  }

  private coerceRow(input: CoerceRowInput) {
    const { row, table, descriptors } = input;

    for (const [key, coerce] of this.coercionsFor(table)) {
      const value = row[key];

      if (value === null) continue;
      if (value === undefined) continue;

      row[key] = coerce(value);
    }

    for (const descriptor of descriptors) {
      this.coerceRelationValue(row, descriptor);
    }
  }

  private coerceRelationValue(
    row: Record<string, unknown>,
    descriptor: IncludeDescriptor,
  ) {
    const value = row[descriptor.name];

    if (value === null) {
      if (descriptor.type === "hasMany") row[descriptor.name] = [];
      return;
    }

    const nested = descriptor.nested ?? [];

    if (typeof value === "string") {
      const parsed: unknown = JSON.parse(value);
      this.coerceRelationItems({
        value: parsed,
        table: descriptor.table,
        nested,
      });
      row[descriptor.name] = parsed;
      return;
    }

    this.coerceRelationItems({
      value,
      table: descriptor.table,
      nested,
    });
  }

  private coerceRelationItems(input: CoerceRelationItemsInput) {
    const { value, table, nested } = input;

    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item !== "object") continue;
        if (item === null) continue;

        this.coerceRow({
          row: item as Record<string, unknown>,
          table,
          descriptors: nested,
        });
      }

      return;
    }

    if (typeof value !== "object") return;
    if (value === null) return;

    this.coerceRow({
      row: value as Record<string, unknown>,
      table,
      descriptors: nested,
    });
  }

  private coercionsFor(table: Table) {
    const cached = this.coercionCache.get(table);

    if (cached) return cached;

    const coercions: ColumnCoercion[] = [];

    for (const [key, column] of Object.entries(table.columns)) {
      const coerce = this.columnCoercer(column);

      if (coerce) coercions.push([key, coerce]);
    }

    this.coercionCache.set(table, coercions);

    return coercions;
  }

  private columnCoercer(column: Column) {
    if (column.type === "array") return this.arrayCoercer(column.element);

    if (column.type === "json") return (value: unknown) => this.toJson(value);
    if (column.type === "jsonb") return (value: unknown) => this.toJson(value);

    return scalarCoercer(column.type);
  }

  private arrayCoercer(element: ArrayElement | undefined) {
    const coerceItem = scalarCoercer(element?.type ?? "string");

    return (value: unknown) => {
      let items = value;

      if (typeof items === "string") {
        items = this.spec.parseArray(items);
      }

      // Bun.SQL returns integer arrays as typed arrays.
      if (ArrayBuffer.isView(items)) {
        items = Array.from(items as Int32Array);
      }

      if (!Array.isArray(items)) return items;
      if (!coerceItem) return items;

      return items.map((item) => {
        if (item === null) return item;

        return coerceItem(item);
      });
    };
  }

  private toJson(value: unknown) {
    if (!this.spec.returnsJsonAsText) return value;
    if (typeof value !== "string") return value;

    const [error, parsed] = mightThrowSync(() => JSON.parse(value));

    if (error) return value;

    return parsed;
  }
}
