import { describe, expect, test } from "bun:test";
import { err, mightThrow, mightThrowSync, ok } from "./index.js";

describe("Errors Module", () => {
  test("ok should return success tuple with null error", () => {
    expect(ok("success")).toEqual([null, "success"]);
  });

  test("err should return error tuple with null data", () => {
    const result = err("NotFoundError", "Resource not found");
    expect(result).toEqual([
      { type: "NotFoundError", message: "Resource not found" },
      null,
    ]);
  });

  describe("mightThrowSync", () => {
    test("should return ok tuple when function succeeds", () => {
      const [error, data] = mightThrowSync(() => "success");
      expect(error).toBeNull();
      expect(data).toBe("success");
    });

    test("should return error tuple when function throws", () => {
      const [error, data] = mightThrowSync(() => JSON.parse("invalid json"));
      expect(error).toBeInstanceOf(SyntaxError);
      expect(data).toBeNull();
    });
  });

  describe("mightThrow", () => {
    test("should return ok tuple when promise resolves", async () => {
      const [error, data] = await mightThrow(Promise.resolve("success"));
      expect(error).toBeNull();
      expect(data).toBe("success");
    });

    test("should return error tuple when promise rejects", async () => {
      const [error, data] = await mightThrow(
        Promise.reject(new Error("Promise failed")),
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("Promise failed");
      expect(data).toBeNull();
    });

    test("should pass through non-Error rejection values", async () => {
      const [error] = await mightThrow<never, string>(
        Promise.reject("string error"),
      );
      expect(error).toBe("string error");
    });
  });
});
