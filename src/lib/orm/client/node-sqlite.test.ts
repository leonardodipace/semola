import { describe, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "./node-sqlite.js";

const openDb = async () => {
  const sql = fromNodeSqlite(new DatabaseSync(":memory:"));

  await sql.unsafe("CREATE TABLE t (flag INTEGER, note TEXT)");

  return sql;
};

describe("fromNodeSqlite", () => {
  test("binds booleans as integers and undefined as null", async () => {
    const sql = await openDb();

    await sql.unsafe("INSERT INTO t VALUES (?, ?)", [true, undefined]);
    await sql.unsafe("INSERT INTO t VALUES (?, ?)", [false, "x"]);

    expect(await sql.unsafe("SELECT flag, note FROM t")).toEqual([
      { flag: 1, note: null },
      { flag: 0, note: "x" },
    ]);

    await sql.close();
  });

  test("runs every statement in multi-statement text", async () => {
    const sql = await openDb();

    await sql.unsafe("CREATE TABLE a (x); CREATE TABLE b (y);");

    const tables = await sql.unsafe(
      "SELECT name FROM sqlite_master WHERE name IN ('a', 'b') ORDER BY name",
    );

    expect(tables).toEqual([{ name: "a" }, { name: "b" }]);

    await sql.close();
  });

  test("keeps semicolons inside string literals on the prepared path", async () => {
    const sql = await openDb();

    await sql.unsafe("INSERT INTO t VALUES (1, 'a;b')");
    await sql.unsafe("INSERT INTO t VALUES (?, 'c;d')", [2]);

    const rows = await sql.unsafe("SELECT note FROM t ORDER BY flag");

    expect(rows).toEqual([{ note: "a;b" }, { note: "c;d" }]);

    await sql.close();
  });

  test("binds parameters when text has a trailing semicolon and comment", async () => {
    const sql = await openDb();

    await sql.unsafe("INSERT INTO t VALUES (?, 'x'); -- done; really", [1]);

    expect(await sql.unsafe("SELECT flag FROM t")).toEqual([{ flag: 1 }]);

    await sql.close();
  });

  test("returns plain row objects", async () => {
    const sql = await openDb();

    const [row] = await sql.unsafe("SELECT 1 AS one");

    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);

    await sql.close();
  });

  test("returns rows for a single statement with a semicolon in a literal", async () => {
    const sql = await openDb();

    expect(await sql.unsafe("SELECT 'a;b' AS v")).toEqual([{ v: "a;b" }]);

    await sql.close();
  });

  test("keeps semicolons inside quoted identifiers on the prepared path", async () => {
    const sql = await openDb();

    expect(await sql.unsafe("SELECT ? AS [a;b]", [1])).toEqual([{ "a;b": 1 }]);
    expect(await sql.unsafe("SELECT ? AS `c;d`", [2])).toEqual([{ "c;d": 2 }]);

    await sql.close();
  });

  test("keeps a statement with a trailing block comment on the prepared path", async () => {
    const sql = await openDb();

    expect(await sql.unsafe("SELECT 1 AS one; /* done */")).toEqual([
      { one: 1 },
    ]);

    await sql.close();
  });

  test("rejects parameters on multi-statement text before writing", async () => {
    const sql = await openDb();

    const run = sql.unsafe(
      "INSERT INTO t VALUES (?, 'a'); INSERT INTO t VALUES (2, 'b')",
      [1],
    );

    await expect(run).rejects.toThrow("multiple statements");
    expect(await sql.unsafe("SELECT * FROM t")).toEqual([]);

    await sql.close();
  });
});
