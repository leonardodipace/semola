import { describe, expect, test } from "bun:test";
import * as policyModule from "./index.js";
import { eq, Policy } from "./index.js";

type Post = {
  id: number;
  title: string;
  authorId: number;
  status: string;
};

describe("Policy", () => {
  test("should export every helper and allow access when forbid conditions do not match", () => {
    expect(Object.keys(policyModule).sort()).toEqual([
      "Policy",
      "and",
      "endsWith",
      "eq",
      "gt",
      "gte",
      "has",
      "hasAny",
      "hasLength",
      "includes",
      "isDefined",
      "isEmpty",
      "isNullish",
      "lt",
      "lte",
      "matches",
      "neq",
      "not",
      "or",
      "startsWith",
    ]);

    const policy = new Policy<Post>();

    policy.allow({
      action: "update",
    });

    policy.forbid({
      action: "update",
      conditions: {
        status: eq("published"),
      },
    });

    const post: Post = {
      id: 1,
      title: "Draft Post",
      authorId: 1,
      status: "draft",
    };

    const publishedPost: Post = {
      id: 2,
      title: "Published Post",
      authorId: 1,
      status: "published",
    };

    expect(policy.can("update", post)).toMatchObject({
      allowed: true,
    });
    expect(policy.can("update", publishedPost)).toMatchObject({
      allowed: false,
    });
  });

  test("should work with multiple conditions", () => {
    const policy = new Policy<Post>();

    policy.allow({
      action: "delete",
      conditions: {
        authorId: eq(1),
        status: eq("draft"),
      },
    });

    const matchingPost: Post = {
      id: 1,
      title: "My Draft",
      authorId: 1,
      status: "draft",
    };

    const nonMatchingPost1: Post = {
      id: 2,
      title: "Someone else's draft",
      authorId: 2,
      status: "draft",
    };

    const nonMatchingPost2: Post = {
      id: 3,
      title: "My published post",
      authorId: 1,
      status: "published",
    };

    expect(policy.can("delete", matchingPost)).toMatchObject({
      allowed: true,
    });
    expect(policy.can("delete", nonMatchingPost1)).toMatchObject({
      allowed: false,
    });
    expect(policy.can("delete", nonMatchingPost2)).toMatchObject({
      allowed: false,
    });
  });

  test("should return reason when forbid rule matches", () => {
    const policy = new Policy<Post>();

    policy.forbid({
      action: "delete",
      reason: "You cannot delete published posts",
      conditions: {
        status: eq("published"),
      },
    });

    const post: Post = {
      id: 1,
      title: "Published Post",
      authorId: 1,
      status: "published",
    };

    const result = policy.can("delete", post);
    expect(result).toMatchObject({
      allowed: false,
      reason: "You cannot delete published posts",
    });
  });

  test("should return reason when allow rule matches", () => {
    const policy = new Policy<Post>();

    policy.allow({
      action: "read",
      reason: "Public posts are visible to everyone",
      conditions: {
        status: eq("published"),
      },
    });

    const post: Post = {
      id: 1,
      title: "Published Post",
      authorId: 1,
      status: "published",
    };

    const result = policy.can("read", post);
    expect(result).toMatchObject({
      allowed: true,
      reason: "Public posts are visible to everyone",
    });
  });

  test("should return undefined reason when no rule matches", () => {
    const policy = new Policy<Post>();

    policy.allow({
      action: "read",
      reason: "Some reason",
    });

    const result = policy.can("delete");
    expect(result).toMatchObject({ allowed: false });
    expect(result.reason).toBeUndefined();
  });

  test("should allow an array of actions in allow()", () => {
    const policy = new Policy<Post>();

    policy.allow({
      action: ["create", "update"],
    });

    const post: Post = {
      id: 1,
      title: "Post",
      authorId: 1,
      status: "draft",
    };

    expect(policy.can("create", post)).toMatchObject({ allowed: true });
    expect(policy.can("update", post)).toMatchObject({ allowed: true });
    expect(policy.can("delete", post)).toMatchObject({ allowed: false });
  });

  test("should allow an array of actions in forbid()", () => {
    const policy = new Policy<Post>();

    policy.allow({ action: ["read", "create", "delete"] });

    policy.forbid({
      action: ["create", "delete"],
    });

    const post: Post = {
      id: 1,
      title: "Post",
      authorId: 1,
      status: "published",
    };

    expect(policy.can("read", post)).toMatchObject({ allowed: true });
    expect(policy.can("create", post)).toMatchObject({ allowed: false });
    expect(policy.can("delete", post)).toMatchObject({ allowed: false });
  });

  test("should match nested object conditions", () => {
    type Post = {
      id: number;
      title: string;
      status: string;
      author: { id: number; name: string };
    };

    const policy = new Policy<Post>();

    policy.allow({
      action: "update",
      conditions: {
        author: { id: eq(1), name: eq("john") },
      },
    });

    expect(
      policy.can("update", {
        id: 2,
        title: "The Deep",
        status: "published",
        author: { id: 1, name: "john" },
      }),
    ).toMatchObject({ allowed: true });

    expect(
      policy.can("update", {
        id: 2,
        title: "The Deep",
        status: "published",
        author: { id: 2, name: "jane" },
      }),
    ).toMatchObject({ allowed: false });
  });

  describe("Empty condition object", () => {
    test("should allow when condition is an empty object", () => {
      const policy = new Policy<Post>();
      policy.allow({
        action: "update",
        conditions: {},
      });

      expect(policy.can("update")).toMatchObject({ allowed: true });
      expect(policy.can("create")).toMatchObject({ allowed: false });
    });

    test("should forbid when condition is an empty object", () => {
      const policy = new Policy<Post>();
      policy.allow({ action: ["update", "create"] });
      policy.forbid({
        action: ["update", "create"],
        conditions: {},
      });

      expect(policy.can("update")).toMatchObject({ allowed: false });
      expect(policy.can("create")).toMatchObject({ allowed: false });
    });
  });
});
