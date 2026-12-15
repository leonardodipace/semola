import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { validateArguments, validateOptions } from "./validate.js";

describe("validateArguments", () => {
  test("throws MissingArgumentError when too few positional values", async () => {
    const defs = [{ name: "pkg", schema: z.string() }];
    const promise = validateArguments(defs, []);

    await expect(promise).rejects.toMatchObject({
      name: "MissingArgumentError",
      message: "Missing argument: pkg",
    });
  });
});

describe("validateOptions", () => {
  test("applies defaults and rejects invalid values", async () => {
    const defs = [
      { name: "separator", schema: z.string().min(1).default(",") },
    ];

    expect(await validateOptions(defs, {})).toEqual({ separator: "," });
    await expect(
      validateOptions(defs, { separator: "" }),
    ).rejects.toMatchObject({
      name: "CliValidationError",
      message: expect.stringContaining("separator"),
    });
  });
});
