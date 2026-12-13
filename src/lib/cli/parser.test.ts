import { describe, expect, test } from "bun:test";
import { CliValidationError } from "./errors.js";
import { parseArgv } from "./parser.js";

describe("parseArgv", () => {
  const optionDefs = [
    { name: "separator", aliases: [] as string[] },
    { name: "first", aliases: ["f"] },
    { name: "tag", aliases: ["t"] },
  ];

  test("extracts positional arguments", () => {
    const parsed = parseArgv(["Hello, world!", "extra"], optionDefs);

    expect(parsed.positional).toEqual(["Hello, world!", "extra"]);
    expect(parsed.options).toEqual({});
  });

  test("parses --name value long options", () => {
    const parsed = parseArgv(["--separator", ","], optionDefs);

    expect(parsed.options).toEqual({ separator: "," });
  });

  test("parses --name=value long options", () => {
    const parsed = parseArgv(["--separator=,"], optionDefs);

    expect(parsed.options).toEqual({ separator: "," });
  });

  test("parses bare boolean long options", () => {
    const parsed = parseArgv(["--first"], optionDefs);

    expect(parsed.options).toEqual({ first: true });
  });

  test("parses short alias with separate value", () => {
    const parsed = parseArgv(["-t", "v1.0.0"], optionDefs);

    expect(parsed.options).toEqual({ tag: "v1.0.0" });
  });

  test("rejects glued short alias values", () => {
    expect(() => parseArgv(["-tv1.0.0"], optionDefs)).toThrow(
      "Unknown option: -tv1.0.0",
    );
  });

  test("rejects a lone dash as an invalid option", () => {
    expect(() => parseArgv(["-"], optionDefs)).toThrow(CliValidationError);
    expect(() => parseArgv(["-"], optionDefs)).toThrow("Invalid option: -");
  });

  test("rejects a single-character name with a double dash", () => {
    expect(() => parseArgv(["--f"], optionDefs)).toThrow("Invalid option: --f");
  });

  test("throws on unknown options", () => {
    expect(() => parseArgv(["--unknown"], optionDefs)).toThrow(
      "Unknown option: --unknown",
    );
  });
});
