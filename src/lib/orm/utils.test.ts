import { describe, expect, test } from "bun:test";
import { quoteIdentifier } from "./utils.js";

describe("quoteIdentifier", () => {
  test("wraps identifiers in double quotes and escapes embedded quotes", () => {
    expect(quoteIdentifier("users")).toBe('"users"');
    expect(quoteIdentifier('a"b')).toBe('"a""b"');
  });
});
