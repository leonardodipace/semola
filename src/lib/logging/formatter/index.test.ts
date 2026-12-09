import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { LogDataType } from "../core/types.js";
import { JSONFormatter } from "./index.js";

beforeAll(() => {
  setSystemTime(new Date("2020-01-10T00:00:00.000Z"));
});

afterAll(() => {
  setSystemTime();
});

function jsonErrorFormat(error: Error) {
  let errorMsg: Record<string, unknown> = {
    errorName: error.name,
    errorMessage: error.message,
  };

  if (error.cause) {
    errorMsg = { ...errorMsg, errorCause: error.cause };
  }

  if (error.stack) {
    errorMsg = { ...errorMsg, stackTrace: error.stack };
  }

  return JSON.stringify(errorMsg);
}

describe("Formatters", () => {
  describe("JSON formatter class", () => {
    test("should format a debug JSON message containing a complex object", () => {
      const object = {
        title: "Ready To Fly",
        status: "published",
        reviews: [
          {
            userId: 10,
            comment: "First comment",
            isAdmin: false,
          },
          {
            userId: 20,
            comment: "Second comment",
            isAdmin: true,
          },
        ],
      };
      const strObj = JSON.stringify(object);
      const header = `"timestamp":"2020-01-10T00:00:00.000Z", "level":"DEBUG"`;
      const position = `"position":{"fileName":"index.ts","row":"1", "column":"10"}`;
      const expected = `{${header}, "prefix":"/api", ${position}, "msg": ${strObj}}`;

      const formatter = new JSONFormatter();
      const data: LogDataType = {
        level: "debug",
        msg: object,
        prefix: "/api",
        fileName: "index.ts",
        row: "1",
        column: "10",
      };

      const res = formatter.format(data);
      expect(expected).toEqualIgnoringWhitespace(res);
      expect(JSON.parse(res)).not.toHaveProperty("position.method");
    });

    test("should format an error message as JSON", () => {
      const error = new Error("Formatting error");
      const errorData = jsonErrorFormat(error);
      const header = `"timestamp":"2020-01-10T00:00:00.000Z", "level":"ERROR"`;
      const position = `"position":{"fileName":"index.ts","row":"1", "column":"10"}`;
      const expected = `{${header}, "prefix":"/api", ${position}, "msg": ${errorData}}`;

      const formatter = new JSONFormatter();
      const data: LogDataType = {
        level: "debug",
        msg: "A message",
        prefix: "/api",
        fileName: "index.ts",
        row: "1",
        column: "10",
      };

      const res = formatter.formatError(data, error);
      expect(expected).toEqualIgnoringWhitespace(res);
      expect(() => JSON.parse(res)).not.toThrow();
      const parsedJSON = JSON.parse(res);
      expect(parsedJSON).not.toHaveProperty("position.method");
      expect(parsedJSON).toHaveProperty("msg.errorName");
      expect(parsedJSON).toHaveProperty("msg.errorMessage");
      expect(parsedJSON).toHaveProperty("msg.stackTrace");
      expect(parsedJSON).not.toHaveProperty("msg.errorCause");
    });
  });
});
