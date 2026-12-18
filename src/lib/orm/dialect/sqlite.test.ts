import { describe, expect, test } from "bun:test";
import { fromBunSql } from "../client/bun-sql.js";
import { beginSqlite, SQLITE_SPEC } from "./sqlite.js";

describe("sqlite dialect", () => {
  test("beginSqlite serializes overlapping begin calls", async () => {
    const sql = fromBunSql(new Bun.SQL(":memory:"));
    const order: string[] = [];

    const first = beginSqlite(sql, async () => {
      order.push("a-start");
      await Bun.sleep(20);
      order.push("a-end");

      return "a";
    });

    const second = beginSqlite(sql, async () => {
      order.push("b-start");
      order.push("b-end");

      return "b";
    });

    expect(await Promise.all([first, second])).toEqual(["a", "b"]);
    expect(order).toEqual(["a-start", "a-end", "b-start", "b-end"]);

    await sql.close();
  });

  test("beginSqlite continues the queue after a rejected transaction", async () => {
    const sql = fromBunSql(new Bun.SQL(":memory:"));

    const first = beginSqlite(sql, async () => {
      throw new Error("boom");
    });

    const second = beginSqlite(sql, async () => "ok");

    await expect(first).rejects.toThrow("boom");
    expect(await second).toBe("ok");

    await sql.close();
  });

  test("beginSqlite still queues a different connection from inside another transaction", async () => {
    const outer = fromBunSql(new Bun.SQL(":memory:"));
    const other = fromBunSql(new Bun.SQL(":memory:"));

    const holdOther = beginSqlite(other, async () => {
      await Bun.sleep(30);
    });

    await Bun.sleep(5);

    await beginSqlite(outer, async () => {
      expect(await beginSqlite(other, async () => "ok")).toBe("ok");
    });

    await holdOther;

    await outer.close();
    await other.close();
  });

  test("beginSqlite queues detached work after the parent transaction ends", async () => {
    const sql = fromBunSql(new Bun.SQL(":memory:"));
    let releaseDetached!: () => void;
    const detachedGate = new Promise<void>((resolve) => {
      releaseDetached = resolve;
    });
    let detachedStarted!: () => void;
    const detachedReady = new Promise<void>((resolve) => {
      detachedStarted = resolve;
    });

    let detached!: Promise<string>;

    await beginSqlite(sql, async () => {
      detached = (async () => {
        detachedStarted();
        await detachedGate;

        return beginSqlite(sql, async () => "detached");
      })();
    });

    await detachedReady;

    const hold = beginSqlite(sql, async () => {
      releaseDetached();
      await Bun.sleep(30);

      return "hold";
    });

    expect(await Promise.all([hold, detached])).toEqual(["hold", "detached"]);

    await sql.close();
  });

  test("array operators treat a cell that is not JSON as unknown", async () => {
    const sql = new Bun.SQL(":memory:");
    const { has, hasEvery, isEmpty } = SQLITE_SPEC.arrayOperators;

    await sql.unsafe("CREATE TABLE t (tags TEXT)");
    await sql.unsafe(`INSERT INTO t VALUES ('a,b'), ('["a"]'), (NULL)`);

    const count = async (where: string, params: unknown[] = []) => {
      const [row] = await sql.unsafe(
        `SELECT COUNT(*) AS n FROM t WHERE ${where}`,
        params,
      );

      return row.n;
    };

    expect(await count(has("tags", "?"), ["a"])).toBe(1);
    expect(await count(`NOT (${has("tags", "?")})`, ["a"])).toBe(0);
    expect(await count(isEmpty("tags", false))).toBe(1);

    await sql.unsafe(`INSERT INTO t VALUES ('["a",null]')`);

    expect(await count(hasEvery("tags", "?"), ['["b"]'])).toBe(0);
    expect(await count(hasEvery("tags", "?"), ['["a"]'])).toBe(2);

    await sql.close();
  });

  test("parseArray returns a cell that is not JSON unchanged", () => {
    expect(SQLITE_SPEC.parseArray('["a"]')).toEqual(["a"]);
    expect(SQLITE_SPEC.parseArray("a,b")).toBe("a,b");
  });
});
