import { describe, expect, test } from "bun:test";
import { fromPg } from "./pg.js";

const fakePool = (failOn?: string) => {
  const statements: string[] = [];
  const releases: Array<boolean | undefined> = [];

  const query = async (text: string) => {
    statements.push(text);

    if (text === failOn) throw new Error(`${text} failed`);

    return { rows: [{ text }] };
  };

  const pool = {
    query,
    connect: async () => ({
      query,
      release: (destroy?: boolean) => {
        releases.push(destroy);
      },
    }),
    end: async () => {},
  };

  return { statements, releases, pool };
};

describe("fromPg", () => {
  test("unsafe returns result rows", async () => {
    const { pool } = fakePool();

    expect(await fromPg(pool).unsafe("SELECT 1")).toEqual([
      { text: "SELECT 1" },
    ]);
  });

  test("begin runs on one checked-out connection and releases it", async () => {
    const { statements, releases, pool } = fakePool();

    await fromPg(pool).begin((tx) => tx.unsafe("SELECT 1"));

    expect(statements).toEqual(["BEGIN", "SELECT 1", "COMMIT"]);
    expect(releases).toEqual([undefined]);
  });

  test("keeps the connection in the pool after a rolled-back transaction", async () => {
    const { releases, pool } = fakePool();

    const run = fromPg(pool).begin(async () => {
      throw new Error("boom");
    });

    await expect(run).rejects.toThrow("boom");
    expect(releases).toEqual([false]);
  });

  test("destroys the connection when ROLLBACK fails", async () => {
    const { releases, pool } = fakePool("ROLLBACK");

    const run = fromPg(pool).begin(async () => {
      throw new Error("boom");
    });

    await expect(run).rejects.toThrow("Rollback failed");
    expect(releases).toEqual([true]);
  });

  test("releases the connection when BEGIN fails", async () => {
    const { releases, pool } = fakePool("BEGIN");

    await expect(fromPg(pool).begin(async () => 1)).rejects.toThrow(
      "BEGIN failed",
    );
    expect(releases).toEqual([false]);
  });

  test("multi-statement text resolves to an empty array", async () => {
    const { pool } = fakePool();
    const multi = { ...pool, query: async () => ({}) as { rows: [] } };

    expect(await fromPg(multi).unsafe("SELECT 1; SELECT 2")).toEqual([]);
  });
});
