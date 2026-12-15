import { describe, expect, test } from "bun:test";
import { getMigrationDialect } from "./index.js";

describe("getMigrationDialect", () => {
  test("resolves dialects by adapter and throws for unsupported adapters", () => {
    const adapter = "mysql";

    expect(getMigrationDialect("sqlite").name).toBe("sqlite");
    expect(getMigrationDialect("postgres").name).toBe("postgres");

    expect(() =>
      // @ts-expect-error - testing runtime guard for values outside the Adapter type
      getMigrationDialect(adapter),
    ).toThrow("Unsupported adapter: mysql");
  });
});
