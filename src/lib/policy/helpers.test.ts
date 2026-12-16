import { describe, expect, test } from "bun:test";
import {
  and,
  endsWith,
  eq,
  gt,
  gte,
  has,
  hasAny,
  hasLength,
  includes,
  isDefined,
  isEmpty,
  isNullish,
  lt,
  lte,
  matches,
  neq,
  not,
  or,
  startsWith,
} from "./helpers.js";

describe("condition helpers", () => {
  test("eq and neq compare strictly", () => {
    expect(eq("draft").fn("draft")).toBe(true);
    expect(eq("draft").fn("published")).toBe(false);
    expect(neq("draft").fn("draft")).toBe(false);
    expect(neq("draft").fn("published")).toBe(true);
  });

  test("comparison helpers respect inclusive and exclusive bounds", () => {
    expect(gt(5).fn(5)).toBe(false);
    expect(gte(5).fn(5)).toBe(true);
    expect(gte(5).fn(6)).toBe(true);
    expect(gte(5).fn(4)).toBe(false);
    expect(lt(5).fn(5)).toBe(false);
    expect(lte(5).fn(5)).toBe(true);
    expect(lte(5).fn(4)).toBe(true);
    expect(lte(5).fn(6)).toBe(false);
    expect(gt(new Date("2020-01-01")).fn(new Date("2030-01-01"))).toBe(true);
  });

  test("not, and, or combine inner helpers", () => {
    expect(not(eq("draft")).fn("draft")).toBe(false);
    expect(not(eq("draft")).fn("published")).toBe(true);
    expect(and(gt(0), lt(10)).fn(5)).toBe(true);
    expect(and(gt(0), lt(10)).fn(10)).toBe(false);
    expect(or(eq("draft"), eq("review")).fn("review")).toBe(true);
    expect(or(eq("draft"), eq("review")).fn("published")).toBe(false);
  });

  test("string helpers match prefix, suffix, substring and pattern", () => {
    expect(startsWith("Hello").fn("Hello World")).toBe(true);
    expect(startsWith("World").fn("Hello World")).toBe(false);
    expect(endsWith("World").fn("Hello World")).toBe(true);
    expect(includes("World").fn("Hello World")).toBe(true);
    expect(includes("xyz").fn("Hello World")).toBe(false);
    expect(matches(/^Hello/).fn("Hello World")).toBe(true);
    expect(matches(/^World/).fn("Hello World")).toBe(false);
  });

  test("has requires every item while hasAny requires one", () => {
    expect(has("tech").fn(["tech", "business"])).toBe(true);
    expect(has(["tech", "finance"]).fn(["tech", "business"])).toBe(false);
    expect(has<string>([]).fn(["tech"])).toBe(true);
    expect(hasAny("finance").fn(["tech", "business"])).toBe(false);
    expect(hasAny(["tech", "finance"]).fn(["tech", "business"])).toBe(true);
    expect(hasAny<string>([]).fn(["tech"])).toBe(false);
  });

  test("hasLength checks exact length and min/max bounds, isEmpty checks zero length", () => {
    expect(hasLength(5).fn("hello")).toBe(true);
    expect(hasLength(2).fn(["a"])).toBe(false);
    expect(hasLength({ min: 1, max: 3 }).fn(["a", "b"])).toBe(true);
    expect(hasLength({ min: 1, max: 3 }).fn([])).toBe(false);
    expect(hasLength({ min: 1, max: 3 }).fn(["a", "b", "c", "d"])).toBe(false);
    expect(hasLength({ min: 2 }).fn(["a"])).toBe(false);
    expect(isEmpty().fn("")).toBe(true);
    expect(isEmpty().fn(["item"])).toBe(false);
  });

  test("isDefined and isNullish treat only null and undefined as missing", () => {
    expect(isDefined().fn(0)).toBe(true);
    expect(isDefined().fn(null)).toBe(false);
    expect(isDefined().fn(undefined)).toBe(false);
    expect(isNullish().fn(undefined)).toBe(true);
    expect(isNullish().fn(false)).toBe(false);
  });
});
