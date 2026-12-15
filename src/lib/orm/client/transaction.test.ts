import { describe, expect, test } from "bun:test";
import { SqlRollbackError } from "../errors.js";
import { runStatementTransaction } from "./transaction.js";

const recordingQuery = (failOn?: string) => {
  const statements: string[] = [];

  const query = async (text: string) => {
    statements.push(text);

    if (text === failOn) throw new Error(`${text} failed`);

    return [];
  };

  return { statements, query };
};

describe("runStatementTransaction", () => {
  test("commits and returns the callback result", async () => {
    const { statements, query } = recordingQuery();

    const result = await runStatementTransaction(query, "BEGIN", async () => {
      return "done";
    });

    expect(result).toBe("done");
    expect(statements).toEqual(["BEGIN", "COMMIT"]);

    const failingBegin = recordingQuery("BEGIN");

    const run = runStatementTransaction(
      failingBegin.query,
      "BEGIN",
      async () => "done",
    );

    await expect(run).rejects.toThrow("BEGIN failed");
    expect(failingBegin.statements).toEqual(["BEGIN"]);
  });

  test("throws SqlRollbackError when ROLLBACK fails", async () => {
    const { query } = recordingQuery("ROLLBACK");

    const run = runStatementTransaction(query, "BEGIN", async () => {
      throw new Error("boom");
    });

    await expect(run).rejects.toBeInstanceOf(SqlRollbackError);
  });

  test("rolls back when COMMIT fails", async () => {
    const { statements, query } = recordingQuery("COMMIT");

    const run = runStatementTransaction(query, "BEGIN", async () => "done");

    await expect(run).rejects.toThrow("COMMIT failed");
    expect(statements).toEqual(["BEGIN", "COMMIT", "ROLLBACK"]);
  });

  test("savepoints release on success and roll back on error, surfacing rollback failures", async () => {
    const { statements, query } = recordingQuery(
      "ROLLBACK TO SAVEPOINT semola_sp_2",
    );

    await runStatementTransaction(query, "BEGIN", async (tx) => {
      await tx.savepoint(async () => "ok");

      const failing = tx.savepoint(async () => {
        throw new Error("inner");
      });

      await expect(failing).rejects.toBeInstanceOf(SqlRollbackError);
      await expect(failing).rejects.toThrow('after "inner"');
    });

    expect(statements).toEqual([
      "BEGIN",
      "SAVEPOINT semola_sp_1",
      "RELEASE SAVEPOINT semola_sp_1",
      "SAVEPOINT semola_sp_2",
      "ROLLBACK TO SAVEPOINT semola_sp_2",
      "COMMIT",
    ]);
  });

  test("rolls back when the callback throws synchronously", async () => {
    const { statements, query } = recordingQuery();

    const run = runStatementTransaction(query, "BEGIN", () => {
      throw new Error("sync");
    });

    await expect(run).rejects.toThrow("sync");
    expect(statements).toEqual(["BEGIN", "ROLLBACK"]);
  });
});
