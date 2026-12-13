import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { LogDataType } from "../core/types.js";
import {
  BaseFormatter,
  dmyFormat,
  isoDateFormat,
  JSONFormatter,
  mdyFormat,
} from "./index.js";

beforeAll(() => {
  setSystemTime(new Date("2020-01-10T00:00:00.000Z"));
});

afterAll(() => {
  setSystemTime();
});

const logData: LogDataType = {
  level: "debug",
  msg: "A message",
  prefix: "/api",
  fileName: "index.ts",
  row: "1",
  column: "10",
};

function baseErrorFormat(error: Error) {
  let errorMsg = `Error name="${error.name}" Error message="${error.message}"`;

  if (error.cause) {
    errorMsg = `${errorMsg} Error cause="${error.cause}"`;
  }

  if (error.stack) {
    errorMsg = `${errorMsg} Stack trace="${error.stack}"`;
  }

  return errorMsg;
}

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
  describe("Base formatter class", () => {
    test("should format a debug message containing a complex object", () => {
      const object = {
        title: "Ready To Fly",
        reviews: [{ userId: 10, comment: "First comment", isAdmin: false }],
      };
      const strObj = JSON.stringify(object);
      const expected = `2020-01-10T00:00:00.000Z  [DEBUG] [/api/index.ts:1:10] : ${strObj}`;

      const res = new BaseFormatter().format({ ...logData, msg: object });
      expect(expected).toEqualIgnoringWhitespace(res);
    });

    test.each([
      ["YYYY-MM-DD", isoDateFormat, "2020-01-10"],
      ["DD-MM-YYYY", dmyFormat, "10-01-2020"],
      ["MM-DD-YYYY", mdyFormat, "01-10-2020"],
    ])("should format a debug message with %s timestamp format", (_label, dateFmt, timestamp) => {
      const expected = `${timestamp}  [DEBUG] [/api/index.ts:1:10] : A message`;

      const res = new BaseFormatter(dateFmt).format(logData);
      expect(expected).toEqualIgnoringWhitespace(res);
    });

    test("should format a debug message with a method or function name", () => {
      const expected =
        "2020-01-10T00:00:00.000Z  [DEBUG] [foo] [/api/index.ts:1:10] : A message";

      const res = new BaseFormatter().format({ ...logData, method: "foo" });
      expect(expected).toEqualIgnoringWhitespace(res);
    });

    test("should format an error message containing the error's 'cause'", () => {
      const error = new Error("Formatting error", {
        cause: new Error("Root error"),
      });
      const errorData = baseErrorFormat(error);
      const expected = `2020-01-10T00:00:00.000Z  [ERROR] [/api/index.ts:1:10] : ${errorData}`;

      const res = new BaseFormatter().formatError(logData, error);
      expect(expected).toEqualIgnoringWhitespace(res);
    });
  });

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

      const res = new JSONFormatter().format({ ...logData, msg: object });
      expect(expected).toEqualIgnoringWhitespace(res);
      expect(JSON.parse(res)).not.toHaveProperty("position.method");
    });

    test("should format a debug JSON message with a method or function name", () => {
      const res = new JSONFormatter().format({ ...logData, method: "foo" });

      expect(JSON.parse(res).position).toEqual({
        method: "foo",
        fileName: "index.ts",
        row: "1",
        column: "10",
      });
    });

    test("should format an error message as JSON", () => {
      const error = new Error("Formatting error");
      const errorData = jsonErrorFormat(error);
      const header = `"timestamp":"2020-01-10T00:00:00.000Z", "level":"ERROR"`;
      const position = `"position":{"fileName":"index.ts","row":"1", "column":"10"}`;
      const expected = `{${header}, "prefix":"/api", ${position}, "msg": ${errorData}}`;

      const res = new JSONFormatter().formatError(logData, error);
      expect(expected).toEqualIgnoringWhitespace(res);
      const parsedJSON = JSON.parse(res);
      expect(parsedJSON).not.toHaveProperty("position.method");
      expect(parsedJSON).toHaveProperty("msg.errorName");
      expect(parsedJSON).toHaveProperty("msg.errorMessage");
      expect(parsedJSON).toHaveProperty("msg.stackTrace");
      expect(parsedJSON).not.toHaveProperty("msg.errorCause");
    });

    test("should format an error message as JSON containing the error's 'cause'", () => {
      const error = new Error("Formatting error", {
        cause: new Error("Root error"),
      });

      const res = new JSONFormatter().formatError(
        { ...logData, method: "foo" },
        error,
      );
      const parsedJSON = JSON.parse(res);
      expect(parsedJSON).toHaveProperty("msg.errorCause");
      expect(parsedJSON).toHaveProperty("position.method", "foo");
    });
  });
});
