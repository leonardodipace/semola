import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import {
  invalidUser,
  providers,
  schemaFor,
} from "./standard-schema.fixtures.js";
import { formatIssuePath, formatValidationIssues } from "./standard-schema.js";
import { validateQuery, validateSchema } from "./validate.js";

describe("Standard Schema support", () => {
  for (const provider of providers) {
    describe(provider, () => {
      test("validateSchema formats nested paths on failure", () => {
        const schema = schemaFor.userWithAge(provider);

        expect(() => validateSchema(schema, invalidUser)).toThrow(
          expect.objectContaining({
            message: expect.stringContaining("user.email:"),
          }),
        );
        expect(() => validateSchema(schema, invalidUser)).toThrow(
          expect.objectContaining({
            message: expect.stringContaining("age:"),
          }),
        );
      });

      test("validateQuery handles single and repeated query parameters", async () => {
        const schema = schemaFor.queryFilterTags(provider);
        const req = new Request("http://localhost?filter=active&tags=a&tags=b");

        const data = await validateQuery(req, schema);

        expect(data).toEqual({ filter: "active", tags: ["a", "b"] });
      });
    });
  }

  test("formatIssuePath handles Valibot path segments", async () => {
    const schema = v.object({
      user: v.object({ email: v.pipe(v.string(), v.email()) }),
    });
    const result = await schema["~standard"].validate(invalidUser);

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
