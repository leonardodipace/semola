import { describe, expect, test } from "bun:test";
import { fromPostgresJs } from "./postgres-js.js";

const fakePostgresJs = () => {
  const calls: string[] = [];

  const tx = {
    unsafe: async (text: string) => {
      calls.push(`tx:${text}`);

      return [{ text }];
    },
    savepoint: async (fn: (inner: unknown) => Promise<unknown>) => {
      calls.push("savepoint");

      return fn(tx);
    },
  };

  const sql = {
    unsafe: async () => [],
    begin: async (fn: (tx: unknown) => Promise<unknown>) => fn(tx),
    end: async () => {
      calls.push("end");
    },
  };

  return { calls, sql };
};

describe("fromPostgresJs", () => {
  test("wraps transactions and nested savepoints", async () => {
    const { calls, sql } = fakePostgresJs();

    const rows = await fromPostgresJs(sql).begin((tx) => {
      return tx.savepoint((inner) => inner.unsafe("SELECT 1"));
    });

    expect(rows).toEqual([{ text: "SELECT 1" }]);
    expect(calls).toEqual(["savepoint", "tx:SELECT 1"]);
  });

  test("close ends the client", async () => {
    const { calls, sql } = fakePostgresJs();

    await fromPostgresJs(sql).close();

    expect(calls).toEqual(["end"]);
  });
});
