import { expect, test } from "bun:test";
import { getDialectSpec } from "./index.js";

test("getDialectSpec throws for unsupported adapters", () => {
  // @ts-expect-error - testing runtime guard for values outside the Adapter type
  expect(() => getDialectSpec("mysql")).toThrow("Unsupported adapter: mysql");
});
