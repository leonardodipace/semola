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
import { Policy } from "./index.js";

describe("hasAny", () => {
  test("returns true when array contains at least one of the values", () => {
    expect(hasAny(["tech", "finance"]).fn(["tech", "business"])).toBe(true);
  });

  test("returns false when array contains none of the values", () => {
    expect(hasAny(["finance", "crypto"]).fn(["tech", "business"])).toBe(false);
  });
});

describe("comparison helpers", () => {
  test("neq returns true only when value differs", () => {
    expect(neq("draft").fn("published")).toBe(true);
    expect(neq("draft").fn("draft")).toBe(false);
  });

  test("lte includes the boundary value", () => {
    expect(lte(5).fn(5)).toBe(true);
    expect(lte(5).fn(6)).toBe(false);
  });
});

describe("string helpers", () => {
  test("startsWith, endsWith and includes check substring position", () => {
    expect(startsWith("Hello").fn("Hello World")).toBe(true);
    expect(startsWith("World").fn("Hello World")).toBe(false);
    expect(endsWith("World").fn("Hello World")).toBe(true);
    expect(endsWith("Hello").fn("Hello World")).toBe(false);
    expect(includes("lo W").fn("Hello World")).toBe(true);
    expect(includes("xyz").fn("Hello World")).toBe(false);
  });

  test("matches tests the string against the pattern", () => {
    expect(matches(/^Hello/).fn("Hello World")).toBe(true);
    expect(matches(/^World/).fn("Hello World")).toBe(false);
  });

  test("matches with a global regex gives the same result on repeated calls", () => {
    const helper = matches(/hello/g);

    expect(helper.fn("hello")).toBe(true);
    expect(helper.fn("hello")).toBe(true);
  });
});

describe("presence helpers", () => {
  test("isEmpty is true only for empty strings and arrays", () => {
    expect(isEmpty().fn([])).toBe(true);
    expect(isEmpty().fn("")).toBe(true);
    expect(isEmpty().fn(["item"])).toBe(false);
    expect(isEmpty().fn("hello")).toBe(false);
  });

  test("isDefined treats falsy values as defined but not null or undefined", () => {
    expect(isDefined().fn(0)).toBe(true);
    expect(isDefined().fn(false)).toBe(true);
    expect(isDefined().fn(null)).toBe(false);
    expect(isDefined().fn(undefined)).toBe(false);
  });
});

describe("hasLength", () => {
  test("number argument requires exact length", () => {
    expect(hasLength(2).fn(["a", "b"])).toBe(true);
    expect(hasLength(2).fn(["a"])).toBe(false);
    expect(hasLength(5).fn("hello")).toBe(true);
  });

  test("supports min and max together", () => {
    expect(hasLength({ min: 1, max: 3 }).fn(["a", "b"])).toBe(true);
    expect(hasLength({ min: 1, max: 3 }).fn([])).toBe(false);
    expect(hasLength({ min: 1, max: 3 }).fn(["a", "b", "c", "d"])).toBe(false);
  });
});

type Post = {
  id: number;
  status: string;
  authorId: number;
  views: number;
  tags: string[];
  title: string;
  publishedAt: Date;
  deletedAt: Date | null | undefined;
};

const base: Post = {
  id: 1,
  status: "draft",
  authorId: 1,
  views: 0,
  tags: [],
  title: "Hello World",
  publishedAt: new Date(),
  deletedAt: null,
};

describe("helpers integrated with Policy", () => {
  test("not(eq) forbids matching value", () => {
    const policy = new Policy<Post>();
    policy.allow({ action: "read", conditions: { authorId: not(eq(999)) } });

    expect(policy.can("read", base)).toMatchObject({ allowed: true });
    expect(policy.can("read", { ...base, authorId: 999 })).toMatchObject({
      allowed: false,
    });
  });

  test("and combines multiple helpers on one field", () => {
    const policy = new Policy<Post>();
    policy.allow({
      action: "read",
      conditions: { views: and(gte(10), lt(100)) },
    });

    expect(policy.can("read", { ...base, views: 50 })).toMatchObject({
      allowed: true,
    });
    expect(policy.can("read", { ...base, views: 5 })).toMatchObject({
      allowed: false,
    });
    expect(policy.can("read", { ...base, views: 100 })).toMatchObject({
      allowed: false,
    });
  });

  test("or allows multiple values on one field", () => {
    const policy = new Policy<Post>();
    policy.allow({
      action: "read",
      conditions: { status: or(eq("draft"), eq("review")) },
    });

    expect(policy.can("read", { ...base, status: "draft" })).toMatchObject({
      allowed: true,
    });
    expect(policy.can("read", { ...base, status: "review" })).toMatchObject({
      allowed: true,
    });
    expect(policy.can("read", { ...base, status: "published" })).toMatchObject({
      allowed: false,
    });
  });

  test("gt on Date field", () => {
    const cutoff = new Date("2025-01-01");
    const policy = new Policy<Post>();
    policy.allow({ action: "read", conditions: { publishedAt: gt(cutoff) } });

    expect(
      policy.can("read", { ...base, publishedAt: new Date("2026-01-01") }),
    ).toMatchObject({ allowed: true });
    expect(
      policy.can("read", { ...base, publishedAt: new Date("2024-01-01") }),
    ).toMatchObject({ allowed: false });
  });

  test("has checks array inclusion (all values)", () => {
    const policy = new Policy<Post>();
    policy.allow({
      action: "read",
      conditions: { tags: has(["tech", "business"]) },
    });

    expect(
      policy.can("read", { ...base, tags: ["tech", "business", "finance"] }),
    ).toMatchObject({ allowed: true });
    expect(policy.can("read", { ...base, tags: ["tech"] })).toMatchObject({
      allowed: false,
    });
  });

  test("isNullish allows null/undefined values", () => {
    const policy = new Policy<Post>();
    policy.allow({ action: "delete", conditions: { deletedAt: isNullish() } });

    expect(policy.can("delete", { ...base, deletedAt: null })).toMatchObject({
      allowed: true,
    });
    expect(
      policy.can("delete", { ...base, deletedAt: new Date() }),
    ).toMatchObject({ allowed: false });
  });
});
