import { describe, expect, test } from "bun:test";
import { parseKeys } from "./keys.js";

describe("parseKeys", () => {
  test("should parse known escape sequences", () => {
    const { keys } = parseKeys(
      "\u001B[1;2D\u001B[1;2C\u001B[1;5D\u001B[1;5C\u001B[1;6D\u001B[1;6C\u001B[3~\u001B[A\u001B[B\u001B[C\u001B[D",
    );

    expect(keys).toEqual([
      { name: "shift_left" },
      { name: "shift_right" },
      { name: "ctrl_left" },
      { name: "ctrl_right" },
      { name: "shift_ctrl_left" },
      { name: "shift_ctrl_right" },
      { name: "delete" },
      { name: "up" },
      { name: "down" },
      { name: "right" },
      { name: "left" },
    ]);
  });

  test("should parse ctrl+backspace common sequences", () => {
    const ctrlW = parseKeys("\u0017");
    expect(ctrlW.keys).toEqual([{ name: "ctrl_backspace" }]);

    const altBackspace = parseKeys("\u001B\u007F");
    expect(altBackspace.keys).toEqual([{ name: "ctrl_backspace" }]);
  });

  test("should ignore unknown CSI instead of cancelling", () => {
    const { keys } = parseKeys("\u001B[1;9C");

    expect(keys).toEqual([]);
  });

  test("should parse home, end and delete sequences", () => {
    const { keys } = parseKeys("\u001B[H\u001B[F\u001B[3~");

    expect(keys).toEqual([
      { name: "home" },
      { name: "end" },
      { name: "delete" },
    ]);
  });

  test("should parse control and text keys", () => {
    const { keys } = parseKeys("\u0001\u0003\t \u007Fa\r\n");

    expect(keys).toEqual([
      { name: "ctrl_a" },
      { name: "ctrl_c" },
      { name: "tab" },
      { name: "space" },
      { name: "backspace" },
      { name: "character", value: "a" },
      { name: "enter" },
      { name: "enter" },
    ]);
  });

  test("should report escape only when it is the trailing byte", () => {
    expect(parseKeys("a\u001Bb").keys).toEqual([
      { name: "character", value: "a" },
      { name: "character", value: "b" },
    ]);

    expect(parseKeys("a\u001B").keys).toEqual([
      { name: "character", value: "a" },
      { name: "escape" },
    ]);
  });

  test("should buffer incomplete CSI sequences until completed", () => {
    const first = parseKeys("\u001B[");
    expect(first.keys).toEqual([]);
    expect(first.remaining).toBe("\u001B[");

    const second = parseKeys(`${first.remaining}A`);
    expect(second.keys).toEqual([{ name: "up" }]);
    expect(second.remaining).toBe("");
  });
});
