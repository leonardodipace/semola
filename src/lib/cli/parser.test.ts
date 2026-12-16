import { describe, expect, test } from "bun:test";
import { mightThrowSync } from "../errors/index.js";
import { CliValidationError } from "./errors.js";
import { parseArgv } from "./parser.js";

describe("parseArgv", () => {
  const optionDefs = [
    { name: "separator", aliases: [] as string[] },
    { name: "first", aliases: ["f"] },
  ];

  test("treats - token as an invalid option and raise an error", () => {
    const [err] = mightThrowSync(() => parseArgv(["--first", "-"], optionDefs));

    expect(err).toBeInstanceOf(CliValidationError);
  });

  test("parses --name value long options with spaces inside a value", () => {
    const parsed = parseArgv(["--separator", "   ,      "], optionDefs);

    expect(parsed.options).toEqual({ separator: "," });
  });

  test("parses --name=value long options", () => {
    const parsed = parseArgv(["--separator=,"], optionDefs);

    expect(parsed.options).toEqual({ separator: "," });
  });

  test("parses bare boolean long options after positionals", () => {
    const parsed = parseArgv(["a", "b", "--first"], optionDefs);

    expect(parsed.positional).toEqual(["a", "b"]);
    expect(parsed.options).toEqual({ first: true });
  });

  test("parses bare boolean short options", () => {
    const parsed = parseArgv(["-f"], optionDefs);

    expect(parsed.options).toEqual({ first: true });
  });

  test("parses multi-character alias with separate value", () => {
    const defs = [{ name: "tag", aliases: ["pkg"] }];
    const parsedNormal = parseArgv(["--tag", "v1.0.0"], defs);
    const parsedAlias = parseArgv(["-pkg", "v1.0.0"], defs);

    expect(parsedNormal.options).toEqual({ tag: "v1.0.0" });
    expect(parsedAlias.options).toEqual({ tag: "v1.0.0" });
  });

  test("throws on unknown options", () => {
    expect(() => parseArgv(["--unknown"], optionDefs)).toThrow(
      "Unknown option: --unknown",
    );
  });

  test("throws an invalid options when passing an alias with more than one dash", () => {
    expect(() => parseArgv(["--f"], optionDefs)).toThrow("Invalid option: --f");
  });
});
