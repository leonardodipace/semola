import { describe, expect, test } from "bun:test";
import { OrmError } from "../errors.js";
import { createOrm } from "../orm/index.js";
import { fromBunSql } from "./bun-sql.js";

const fakeBunSql = (adapter?: string) => {
  const beginArgs: unknown[][] = [];

  const sql = {
    options: { adapter },
    unsafe: async () => [],
    begin: async (...args: unknown[]) => {
      beginArgs.push(args);

      const run = args[args.length - 1] as (tx: unknown) => Promise<unknown>;

      return run({ unsafe: async () => [], savepoint: async () => undefined });
    },
    close: async () => {},
  };

  return { beginArgs, sql };
};

describe("fromBunSql", () => {
  test("reads the adapter from Bun.SQL options", () => {
    expect(fromBunSql(new Bun.SQL(":memory:")).adapter).toBe("sqlite");
    expect(
      fromBunSql(new Bun.SQL("postgres://localhost:5432/app")).adapter,
    ).toBe("postgres");
  });

  test("starts sqlite transactions with BEGIN IMMEDIATE", async () => {
    const { beginArgs, sql } = fakeBunSql("sqlite");

    await fromBunSql(sql).begin(async () => "ok");

    expect(beginArgs[0]?.[0]).toBe("IMMEDIATE");
  });

  test("starts postgres transactions without a mode", async () => {
    const { beginArgs, sql } = fakeBunSql("postgres");

    await fromBunSql(sql).begin(async () => "ok");

    expect(beginArgs[0]).toHaveLength(1);
  });

  test("rejects unsupported Bun.SQL adapters", () => {
    const { sql } = fakeBunSql("mysql");

    expect(() => fromBunSql(sql)).toThrow("Unsupported Bun.SQL adapter: mysql");
  });

  test("rejects clients that are not Bun.SQL", () => {
    const { sql } = fakeBunSql(undefined);

    expect(() => fromBunSql(sql)).toThrow(OrmError);
    expect(() => fromBunSql(sql)).toThrow("wrap with fromPg");
  });

  test("reuses one wrapper per Bun.SQL instance", () => {
    const sql = new Bun.SQL(":memory:");

    expect(fromBunSql(sql)).toBe(fromBunSql(sql));
  });

  test("rejects nested $transaction across two ORMs sharing one Bun.SQL", async () => {
    const sql = new Bun.SQL(":memory:");
    const a = createOrm({ client: sql, tables: {} });
    const b = createOrm({ client: sql, tables: {} });

    const run = a.$transaction(async () => {
      await b.$transaction(async () => undefined);
    });

    await expect(run).rejects.toThrow(
      "cannot start a transaction within a transaction",
    );

    await sql.close();
  });
});
