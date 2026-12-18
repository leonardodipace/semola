import { describe, expect, test } from "bun:test";
import { PlaceholderGenerator } from "./placeholder.js";
import { POSTGRES_SPEC } from "./postgres.js";
import { selectClauseBuilder } from "./select-clause.js";
import { SQLITE_SPEC } from "./sqlite.js";
import { usersTable } from "./test-fixtures.js";

describe("select-clause", () => {
  test("builds select columns and rejects unknown select keys", () => {
    const columns = (select: Record<string, boolean>) => {
      return selectClauseBuilder.buildColumns({
        table: usersTable,
        select,
        spec: SQLITE_SPEC,
      });
    };

    expect(columns({ id: true, firstName: true })).toBe(
      '"id" AS "id", "first_name" AS "firstName"',
    );
    expect(columns({})).toBe(
      '"id" AS "id", "first_name" AS "firstName", "created_at" AS "createdAt", "is_active" AS "isActive"',
    );
    expect(() => columns({ nickname: true })).toThrow(
      'Unknown select key "nickname" on table users',
    );
    expect(columns({ id: true, firstName: false })).toBe('"id" AS "id"');
    expect(() => columns({ firstName: false })).toThrow(
      "select must include at least one selected column on table users",
    );
  });

  test("reads Postgres dates as text so drivers cannot shift them to local time", () => {
    expect(
      selectClauseBuilder.buildColumns({
        table: usersTable,
        select: { id: true, createdAt: true },
        spec: POSTGRES_SPEC,
      }),
    ).toBe('"id" AS "id", "created_at"::text AS "createdAt"');
  });

  test("builds order and pagination fragments", () => {
    expect(
      selectClauseBuilder.buildOrderBy(usersTable, {
        createdAt: "desc",
        firstName: "asc",
      }),
    ).toBe('"created_at" DESC, "first_name" ASC');

    const sqlitePagination = selectClauseBuilder.buildPagination(
      SQLITE_SPEC,
      new PlaceholderGenerator(SQLITE_SPEC).asFn(),
      undefined,
      3,
    );
    const postgresPagination = selectClauseBuilder.buildPagination(
      POSTGRES_SPEC,
      new PlaceholderGenerator(POSTGRES_SPEC).asFn(),
      undefined,
      3,
    );

    expect(sqlitePagination).toEqual({
      sql: "LIMIT -1 OFFSET ?",
      params: [3],
    });
    expect(postgresPagination).toEqual({
      sql: "LIMIT ALL OFFSET $1",
      params: [3],
    });
  });

  test("returns null for empty or missing distinct", () => {
    expect(selectClauseBuilder.buildDistinct(usersTable, [])).toBe(null);
    expect(selectClauseBuilder.buildDistinct(usersTable)).toBe(null);
  });
});
