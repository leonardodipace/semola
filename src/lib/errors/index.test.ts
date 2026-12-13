import { describe, expect, test } from "bun:test";
import { err, mightThrow, mightThrowSync, ok } from "./index.js";

describe("Errors Module", () => {
  describe("ok", () => {
    test("should return success tuple with null error", () => {
      const result = ok("success");
      expect(result).toEqual([null, "success"]);
    });
  });

  describe("err", () => {
    test("should return error tuple with null data", () => {
      const result = err("NotFoundError", "Resource not found");
      expect(result).toEqual([
        { type: "NotFoundError", message: "Resource not found" },
        null,
      ]);
    });
  });

  describe("mightThrowSync", () => {
    test("should return ok tuple when function succeeds", () => {
      const fn = () => "success";
      const [error, data] = mightThrowSync(fn);
      expect(error).toBeNull();
      expect(data).toBe("success");
    });

    test("should return error tuple when function throws", () => {
      const fn = () => {
        throw new Error("Something went wrong");
      };
      const [error, data] = mightThrowSync(fn);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("Something went wrong");
      expect(data).toBeNull();
    });
  });

  describe("mightThrow", () => {
    test("should return ok tuple when promise resolves", async () => {
      const promise = Promise.resolve("success");
      const [error, data] = await mightThrow(promise);
      expect(error).toBeNull();
      expect(data).toBe("success");
    });

    test("should return error tuple when promise rejects", async () => {
      const promise = Promise.reject(new Error("Promise failed"));
      const [error, data] = await mightThrow(promise);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("Promise failed");
      expect(data).toBeNull();
    });
  });
});
