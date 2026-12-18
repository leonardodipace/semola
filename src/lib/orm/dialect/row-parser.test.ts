import { describe, expect, test } from "bun:test";
import { boolean, date, json, jsonb, uuid } from "../column/index.js";
import { defineTable } from "../table/index.js";
import { POSTGRES_SPEC } from "./postgres.js";
import { RowParser } from "./row-parser.js";
import { SQLITE_SPEC } from "./sqlite.js";
import { postsTable, usersTable } from "./test-fixtures.js";
import type { IncludeDescriptor } from "./types.js";

const eventsTable = defineTable({
  sqlName: "events",
  columns: {
    id: uuid("id").primaryKey().notNull(),
    payload: json("payload").notNull(),
    meta: jsonb("meta").notNull(),
    published: boolean("published").notNull(),
  },
});

const rowParser = new RowParser(SQLITE_SPEC);

describe("row-parser", () => {
  test("leaves already-parsed JSON string scalars unchanged", () => {
    const rows: Array<Record<string, unknown>> = [
      {
        id: "e-1",
        payload: "anon",
        meta: '"anon"',
        published: true,
      },
    ];

    rowParser.parseRows({ table: eventsTable, rows, descriptors: [] });

    expect(rows).toEqual([
      {
        id: "e-1",
        payload: "anon",
        meta: "anon",
        published: true,
      },
    ]);
  });

  test("keeps driver-decoded JSON strings when JSON is not returned as text", () => {
    const rows: Array<Record<string, unknown>> = [
      { id: "e-1", payload: "42", meta: "true", published: true },
    ];

    new RowParser(POSTGRES_SPEC).parseRows({
      table: eventsTable,
      rows,
      descriptors: [],
    });

    expect(rows).toEqual([
      { id: "e-1", payload: "42", meta: "true", published: true },
    ]);
  });

  test("parses JSON include values and normalizes null hasMany values", () => {
    const descriptors = [
      { name: "posts", type: "hasMany", table: postsTable },
      { name: "author", type: "hasOne", table: usersTable },
    ] satisfies Array<IncludeDescriptor>;
    const rows: Array<Record<string, unknown>> = [
      { id: "u-1", posts: null, author: null },
      {
        id: "u-2",
        posts: '[{"id":"p-1","title":"Hello","authorId":"u-2"}]',
        author: '{"id":"u-1","firstName":"Ada","isActive":1}',
      },
    ];

    rowParser.parseRows({ table: usersTable, rows, descriptors });

    expect(rows).toEqual([
      { id: "u-1", posts: [], author: null },
      {
        id: "u-2",
        posts: [{ id: "p-1", title: "Hello", authorId: "u-2" }],
        author: { id: "u-1", firstName: "Ada", isActive: true },
      },
    ]);
  });

  test("coerces boolean values in nested relation objects", () => {
    const descriptors = [
      {
        name: "posts",
        type: "hasMany",
        table: postsTable,
        nested: [
          { name: "author", type: "hasOne", table: usersTable, nested: [] },
        ],
      },
    ] satisfies Array<IncludeDescriptor>;
    const rows: Array<Record<string, unknown>> = [
      {
        id: "u-1",
        posts:
          '[{"id":"p-1","title":"Hello","authorId":"u-1","author":{"id":"u-1","firstName":"Ada","isActive":0}}]',
      },
    ];

    rowParser.parseRows({ table: usersTable, rows, descriptors });

    const posts = rows[0]?.posts as Array<Record<string, unknown>>;
    const author = posts[0]?.author as Record<string, unknown>;

    expect(author?.isActive).toBe(false);
  });
});

describe("row-parser dates", () => {
  const datesTable = defineTable({
    sqlName: "dates",
    columns: { at: date("at") },
  });

  const parse = (value: string) => {
    const rows: Array<Record<string, unknown>> = [{ at: value }];

    rowParser.parseRows({ table: datesTable, rows, descriptors: [] });

    const [row] = rows;

    return row?.at;
  };

  test("reads timestamps without a zone as UTC", () => {
    expect(parse("2025-01-02 03:04:05")).toEqual(
      new Date("2025-01-02T03:04:05.000Z"),
    );
    expect(parse("2025-01-02T03:04:05.6")).toEqual(
      new Date("2025-01-02T03:04:05.600Z"),
    );
    expect(parse("2025-01-02 03:04:05.678912")).toEqual(
      new Date("2025-01-02T03:04:05.678Z"),
    );
  });

  test("keeps explicit offsets, including Postgres hour-only offsets", () => {
    expect(parse("2025-01-02 04:04:05.678+01")).toEqual(
      new Date("2025-01-02T03:04:05.678Z"),
    );
    expect(parse("2025-01-02T03:04:05.678Z")).toEqual(
      new Date("2025-01-02T03:04:05.678Z"),
    );
    expect(parse("2025-01-02")).toEqual(new Date("2025-01-02T00:00:00.000Z"));
  });

  test("reads negative, minute and microsecond offsets and years below 100", () => {
    expect(parse("2025-01-02 03:04:05-08")).toEqual(
      new Date("2025-01-02T11:04:05.000Z"),
    );
    expect(parse("2025-01-02 03:04:05.678912+05:30")).toEqual(
      new Date("2025-01-01T21:34:05.678Z"),
    );
    expect(parse("2025-01-02 03:04:05.678912+00")).toEqual(
      new Date("2025-01-02T03:04:05.678Z"),
    );
    expect(parse("0099-01-02 03:04:05")).toEqual(
      new Date("0099-01-02T03:04:05.000Z"),
    );
  });

  test("rejects timestamps a Date cannot hold", () => {
    expect(() => parse("infinity")).toThrow(
      'Cannot read timestamp "infinity" as a Date',
    );
    expect(() => parse("0044-03-15 00:00:00 BC")).toThrow("Cannot read");
  });
});
