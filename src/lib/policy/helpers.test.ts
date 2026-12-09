import { describe, expect, test } from "bun:test";
import {
  and,
  eq,
  gt,
  gte,
  has,
  hasAny,
  hasLength,
  isNullish,
  lt,
  not,
  or,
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

describe("hasLength", () => {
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
