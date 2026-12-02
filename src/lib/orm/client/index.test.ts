import { describe, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { OrmError } from "../errors.js";
import { fromNodeSqlite, toSqlClient } from "./index.js";
import type { OrmClientInput } from "./types.js";

describe("toSqlClient", () => {
  test("returns an already wrapped client as-is", () => {
    const client = fromNodeSqlite(new DatabaseSync(":memory:"));

    expect(toSqlClient(client)).toBe(client);
  });

  test("rejects missing, primitive and plain-object clients with the supported list", () => {
    const inputs = [undefined, 1, "x", null, true, [], {}];

    for (const input of inputs) {
      const run = () => toSqlClient(input as unknown as OrmClientInput);

      expect(run).toThrow(OrmError);
      expect(run).toThrow("wrap with fromPg");
    }
  });
});
