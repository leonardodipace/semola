// #region policy
import { eq, gte, has, hasAny, Policy } from "semola/policy";

type Post = {
  status: "draft" | "published";
  tags: string[];
  words: number;
};

const posts = new Policy<Post>();

posts.allow({
  action: "promote",
  conditions: {
    status: eq("published"),
    tags: hasAny(["featured", "editors-pick"]),
    words: gte(300),
  },
});
posts.forbid({
  action: "promote",
  conditions: { tags: has("sponsored") },
  reason: "Sponsored posts never reach the home page",
});

const post: Post = { status: "published", tags: ["featured"], words: 1200 };

const promoted = posts.can("promote", post);
// { allowed: true }
const sponsored = posts.can("promote", { ...post, tags: ["featured", "sponsored"] });
// { allowed: false, reason: "Sponsored posts never reach the home page" }
const archived = posts.can("archive", post);
// { allowed: false }: no rule covers "archive"
// #endregion
export { archived, promoted, sponsored };
