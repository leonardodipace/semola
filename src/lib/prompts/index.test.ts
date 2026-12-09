import { describe, expect, test } from "bun:test";
import type { Key, PromptRuntime } from "./core/types.js";
import { PromptEnvironmentError } from "./errors.js";
import { confirm, input, number, password, select } from "./index.js";

const stripAnsi = (value: string) => {
  return Bun.stripANSI(value);
};

class MockPromptRuntime implements PromptRuntime {
  private readonly keys: Key[];
  private readonly interactive: boolean;
  public frames: string[] = [];
  public doneFrames: string[] = [];
  public closed = false;

  public constructor(keys: Key[], interactive = true) {
    this.keys = [...keys];
    this.interactive = interactive;
  }

  public isInteractive() {
    return this.interactive;
  }

  public init() {
    if (!this.interactive) {
      throw new PromptEnvironmentError(
        "Interactive prompts require a TTY with raw mode support",
      );
    }
  }

  public readKey(): Promise<Key> {
    const key = this.keys.shift();

    if (!key) {
      throw new Error("No more mock keys available");
    }

    return Promise.resolve(key);
  }

  public render(frame: string) {
    this.frames.push(frame);
  }

  public done(frame: string) {
    this.doneFrames.push(frame);
  }

  public close() {
    this.closed = true;
  }
}

describe("prompts", () => {
  test("input should collect characters and submit", async () => {
    const runtime = new MockPromptRuntime([
      { name: "character", value: "h" },
      { name: "character", value: "i" },
      { name: "enter" },
    ]);

    const value = await input({ message: "Name" }, runtime);
    expect(value).toBe("hi");
    const doneFrame = runtime.doneFrames.at(-1);

    expect(stripAnsi(doneFrame ?? "")).toContain("✔ Name hi");
  });

  test("password should hide displayed value and resolve raw value", async () => {
    const runtime = new MockPromptRuntime([
      { name: "character", value: "s" },
      { name: "character", value: "3" },
      { name: "character", value: "c" },
      { name: "character", value: "r" },
      { name: "character", value: "e" },
      { name: "character", value: "t" },
      { name: "enter" },
    ]);

    const value = await password({ message: "Password" }, runtime);
    expect(value).toBe("s3cret");
    expect(stripAnsi(runtime.frames.at(-1) ?? "")).not.toContain("s3cret");
    expect(stripAnsi(runtime.doneFrames.at(-1) ?? "")).toContain("✔ Password");
    expect(stripAnsi(runtime.doneFrames.at(-1) ?? "")).not.toContain("s3cret");
  });

  test("confirm should toggle and submit", async () => {
    const runtime = new MockPromptRuntime([
      { name: "character", value: "y" },
      { name: "enter" },
    ]);

    const value = await confirm({ message: "Continue?" }, runtime);
    expect(value).toBe(true);
  });

  test("number should validate min and then pass", async () => {
    const runtime = new MockPromptRuntime([
      { name: "character", value: "5" },
      { name: "enter" },
      { name: "backspace" },
      { name: "character", value: "1" },
      { name: "character", value: "0" },
      { name: "enter" },
    ]);

    const value = await number({ message: "Count", min: 10 }, runtime);
    expect(value).toBe(10);
    const hasValidationError = runtime.frames.some((frame) =>
      frame.includes("greater than or equal to 10"),
    );
    expect(hasValidationError).toBe(true);
  });

  test("should throw cancelled error on escape", async () => {
    const runtime = new MockPromptRuntime([{ name: "escape" }]);

    const promise = input({ message: "Name" }, runtime);

    await expect(promise).rejects.toMatchObject({
      name: "PromptCancelledError",
      message: "Interrupted, bye!",
    });
  });

  test("should throw environment error when runtime is not interactive", async () => {
    const runtime = new MockPromptRuntime([], false);

    const promise = input({ message: "Name" }, runtime);

    await expect(promise).rejects.toMatchObject({
      name: "PromptEnvironmentError",
      message: "Interactive prompts require a TTY with raw mode support",
    });
  });

  test("should support validate and transform callbacks", async () => {
    const runtime = new MockPromptRuntime([
      { name: "character", value: "a" },
      { name: "enter" },
      { name: "backspace" },
      { name: "character", value: "n" },
      { name: "character", value: "o" },
      { name: "character", value: "k" },
      { name: "enter" },
    ]);

    const value = await input(
      {
        message: "Tag",
        validate: (raw) => (raw.length < 2 ? "Too short" : null),
        transform: (raw) => raw.toUpperCase(),
      },
      runtime,
    );

    expect(value).toBe("NOK");
  });

  test("select should skip disabled options and wrap", async () => {
    const runtime = new MockPromptRuntime([{ name: "up" }, { name: "enter" }]);

    const value = await select(
      {
        message: "Color",
        choices: [
          { value: "red", disabled: true },
          { value: "blue" },
          { value: "green", disabled: true },
          { value: "yellow" },
        ],
      },
      runtime,
    );

    expect(value).toBe("yellow");
  });
});
