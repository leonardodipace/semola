import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { Cli as CLI } from "./cli.js";

const app = () => new CLI({ name: "app" });

const runCommand = () => app().command("run");

describe("Command", () => {
  test("rejects duplicate option aliases", () => {
    expect(() => {
      runCommand()
        .option("tag", { schema: z.string(), aliases: ["t"] })
        .option("type", { schema: z.string(), aliases: ["t"] });
    }).toThrow('Option alias "t" already exists');
  });
});
