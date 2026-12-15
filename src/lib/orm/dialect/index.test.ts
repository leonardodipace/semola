import { describe, expect, test } from "bun:test";
import { getDialect } from "./index.js";
import { usersTable } from "./test-fixtures.js";

describe("getDialect", () => {
  test("resolves the spec for each adapter", () => {
    const input = { table: usersTable, relations: {} };

    expect(getDialect({ adapter: "sqlite", ...input }).name).toBe("sqlite");
    expect(getDialect({ adapter: "postgres", ...input }).name).toBe("postgres");
  });

  test("throws for unsupported adapters", () => {
    expect(() =>
      // @ts-expect-error - testing runtime guard for values outside the Adapter type
      getDialect({ adapter: "mysql", table: usersTable, relations: {} }),
    ).toThrow("Unsupported adapter: mysql");
  });
});
