import { describe, expect, test } from "bun:test";
import { eq, has, Policy } from "./index.js";

type Post = {
  id: number;
  title: string;
  authorId: number;
  status: string;
};

type User = {
  id: number;
  name: string;
  roles: string[];
  age: number;
  posts: Post[];
  meta: {
    createdAt: Date;
    updatedAt: Date;
  };
};

describe("Policy", () => {
  test("should allow access when conditions match", () => {
    const policy = new Policy<Post>();

    policy.allow({
      action: "read",
      conditions: {
        status: eq("published"),
      },
    });

    const post: Post = {
      id: 1,
      title: "Sample Post",
      authorId: 1,
      status: "published",
    };

    expect(policy.can("read", post)).toMatchObject({
      allowed: true,
    });
  });

  test("should forbid access when forbid conditions match", () => {
    const policy = new Policy<Post>();

    policy.forbid({
      action: "update",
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

    expect(policy.can("update", post)).toMatchObject({
      allowed: false,
    });
  });

  test("should allow access when forbid conditions do not match", () => {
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

  test("should deny access when no matching rule exists", () => {
    const policy = new Policy<Post>();

    policy.allow({
      action: "read",
    });

    expect(policy.can("delete")).toMatchObject({ allowed: false });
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

  describe("array conditions", () => {
    test("should allow when array contains a specific object", () => {
      const policy = new Policy<User>();

      const post: Post = {
        id: 1,
        title: "Hello",
        authorId: 1,
        status: "published",
      };

      policy.allow({ action: "delete", conditions: { posts: has(post) } });

      const userWithPost: User = {
        id: 1,
        name: "Alice",
        roles: [],
        age: 30,
        posts: [post],
        meta: { createdAt: new Date(), updatedAt: new Date() },
      };

      const userWithDifferentPost: User = {
        id: 2,
        name: "Bob",
        roles: [],
        age: 25,
        posts: [{ ...post, id: 2 }],
        meta: { createdAt: new Date(), updatedAt: new Date() },
      };

      expect(policy.can("delete", userWithPost)).toMatchObject({
        allowed: true,
      });
      expect(policy.can("delete", userWithDifferentPost)).toMatchObject({
        allowed: false,
      });
    });
  });

  describe("Date conditions", () => {
    test("should deny when Date values differ", () => {
      const policy = new Policy<User>();

      const conditionDate = new Date("2024-01-01");
      const actualDate = new Date("2025-01-01");

      policy.allow({
        action: "read",
        conditions: {
          meta: { createdAt: eq(conditionDate), updatedAt: eq(conditionDate) },
        },
      });

      const user: User = {
        id: 1,
        name: "Alice",
        roles: [],
        age: 30,
        posts: [],
        meta: { createdAt: actualDate, updatedAt: actualDate },
      };

      expect(policy.can("read", user)).toMatchObject({ allowed: false });
    });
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

    test("should allow when mixing empty conditions with defined conditions", () => {
      const post: Post = {
        id: 100,
        authorId: 1,
        status: "draft",
        title: "The Deep",
      };

      const policy = new Policy<Post>();
      policy.allow({
        action: "update",
        conditions: {
          authorId: eq(1),
        },
      });

      policy.allow({
        action: "create",
        conditions: {},
      });

      expect(policy.can("update", post)).toMatchObject({ allowed: true });
      expect(policy.can("create")).toMatchObject({ allowed: true });
    });

    test("should forbid when condition is an empty object", () => {
      const policy = new Policy<Post>();
      policy.forbid({
        action: ["update", "create"],
        conditions: {},
      });

      expect(policy.can("update")).toMatchObject({ allowed: false });
      expect(policy.can("create")).toMatchObject({ allowed: false });
    });
  });
});
