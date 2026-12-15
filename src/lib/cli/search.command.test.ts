import { describe, expect, test } from "bun:test";
import {
  levenshteinDistance,
  searchPossibleCommands,
} from "./search.command.js";

describe("Search command", () => {
  const commands = ["create", "pull", "migrate", "audit", "push"];

  describe("Levenshtein distance", () => {
    test.each([
      { first: "kitten", second: "sitting", expected: 3 },
      { first: "book", second: "back", expected: 2 },
      { first: "", second: "test", expected: 4 },
    ])("dist('$first', '$second') = $expected", (data) => {
      const { first, second, expected } = data;
      expect(levenshteinDistance(first, second)).toBe(expected);
    });
  });

  describe("Retrive commands", () => {
    test.each([
      {
        expectedCommands: ["migrate", "create"] as string[],
        userCommand: "grate",
      },
      { expectedCommands: [] as string[], userCommand: "mgrtat" },
    ])("should return a list of similar commands for '$userCommand'", (data) => {
      const { expectedCommands, userCommand } = data;

      expect(searchPossibleCommands(commands, userCommand)).toEqual(
        expectedCommands,
      );
    });
  });
});
