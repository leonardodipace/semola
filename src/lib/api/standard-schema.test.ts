import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import { formatIssuePath, formatValidationIssues } from "./standard-schema.js";

describe("Standard Schema support", () => {
  test("formatIssuePath handles Valibot path segments", async () => {
    const schema = v.object({
      user: v.object({ email: v.pipe(v.string(), v.email()) }),
    });
    const result = await schema["~standard"].validate({
      user: { email: "bad" },
    });

    if (!result.issues) {
      throw new Error("expected validation failure");
    }

    const [emailIssue] = result.issues;

    if (!emailIssue) {
      throw new Error("expected email validation issue");
    }

    expect(formatIssuePath(emailIssue)).toBe("user.email");
    expect(formatValidationIssues(result.issues)).toContain("user.email:");
  });
});
