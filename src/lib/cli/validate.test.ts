import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { validateArguments, validateValue } from "./validate.js";

describe("validateValue", () => {
  test("returns validated value on success", async () => {
    const value = await validateValue(z.string().min(1), "hello", "str");

    expect(value).toBe("hello");
  });

  test("throws CliValidationError with formatted message on failure", async () => {
    const promise = validateValue(z.string().min(3), "hi", "str");

    await expect(promise).rejects.toMatchObject({
      name: "CliValidationError",
      message: expect.stringContaining("str:"),
    });
  });
});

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
