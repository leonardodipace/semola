import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { LogDataType } from "../core/types.js";
import { BaseFormatter, dmyFormat, JSONFormatter, mdyFormat } from "./index.js";

beforeAll(() => {
  setSystemTime(new Date("2020-01-10T00:00:00.000Z"));
});

afterAll(() => {
  setSystemTime();
});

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
    test("should format a message with upper-cased level", () => {
      const expected =
        "2020-01-10T00:00:00.000Z  [WARNING] [/api/index.ts:1:10] : A message";

      const formatter = new BaseFormatter();
      const data: LogDataType = {
        level: "warning",
        msg: "A message",
        prefix: "/api",
        fileName: "index.ts",
        row: "1",
        column: "10",
      };

      const res = formatter.format(data);
      expect(expected).toEqualIgnoringWhitespace(res);
    });

    test("should format a debug message containing a simple object", () => {
      const expected =
        '2020-01-10T00:00:00.000Z  [DEBUG] [/api/index.ts:1:10] : {"msg": "A message"}';

      const formatter = new BaseFormatter();
      const data: LogDataType = {
        level: "debug",
        msg: { msg: "A message" },
        prefix: "/api",
        fileName: "index.ts",
        row: "1",
        column: "10",
      };

      const res = formatter.format(data);
      expect(expected).toEqualIgnoringWhitespace(res);
    });

    test("should format a debug message with DD-MM-YYYY timestamp format", () => {
      const expected = "10-01-2020  [DEBUG] [/api/index.ts:1:10] : A message";

      const formatter = new BaseFormatter(dmyFormat);
      const data: LogDataType = {
        level: "debug",
        msg: "A message",
        prefix: "/api",
        fileName: "index.ts",
        row: "1",
        column: "10",
      };

      const res = formatter.format(data);
      expect(expected).toEqualIgnoringWhitespace(res);
    });

    test("should format a debug message with MM-DD-YYYY timestamp format", () => {
      const expected = "01-10-2020  [DEBUG] [/api/index.ts:1:10] : A message";

      const formatter = new BaseFormatter(mdyFormat);
      const data: LogDataType = {
        level: "debug",
        msg: "A message",
        prefix: "/api",
        fileName: "index.ts",
        row: "1",
        column: "10",
      };

      const res = formatter.format(data);
      expect(expected).toEqualIgnoringWhitespace(res);
    });

    test("should format an error message containing the error's 'cause'", () => {
      const error = new Error("Formatting error", {
        cause: new Error("Root error"),
      });
      const errorData = baseErrorFormat(error);
      const expected = `2020-01-10T00:00:00.000Z  [ERROR] [/api/index.ts:1:10] : ${errorData}`;

      const formatter = new BaseFormatter();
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
      expect(
        formatter.formatError(data, new Error("Plain error")),
      ).not.toContain("Error cause=");
    });

    test("should format a debug message with a method or function name", () => {
      const expected =
        "2020-01-10T00:00:00.000Z  [DEBUG] [foo] [/api/index.ts:1:10] : A message";

      const formatter = new BaseFormatter();
      const data: LogDataType = {
        level: "debug",
        msg: "A message",
        prefix: "/api",
        fileName: "index.ts",
        method: "foo",
        row: "1",
        column: "10",
      };

      const res = formatter.format(data);
      expect(expected).toEqualIgnoringWhitespace(res);
    });
  });

  describe("JSON formatter class", () => {
    test("should format a debug JSON message with DD-MM-YYYY timestamp format", () => {
      const header = `"timestamp":"10-01-2020", "level":"DEBUG"`;
      const position = `"position":{"fileName":"index.ts","row":"1", "column":"10"}`;
      const expected = `{${header}, "prefix":"/api", ${position}, "msg": "A message"}`;

      const formatter = new JSONFormatter(dmyFormat);
      const data: LogDataType = {
        level: "debug",
        msg: "A message",
        prefix: "/api",
        fileName: "index.ts",
        row: "1",
        column: "10",
      };

      const res = formatter.format(data);
      expect(expected).toEqualIgnoringWhitespace(res);
      expect(JSON.parse(res)).not.toHaveProperty("position.method");
    });

    test("should format a message as JSON without a method", () => {
      const header = `"timestamp":"2020-01-10T00:00:00.000Z", "level":"WARNING"`;
      const position = `"position":{"fileName":"index.ts","row":"1", "column":"10"}`;
      const expected = `{${header}, "prefix":"/api", ${position}, "msg": "A message"}`;

      const formatter = new JSONFormatter();
      const data: LogDataType = {
        level: "warning",
        msg: "A message",
        prefix: "/api",
        fileName: "index.ts",
        row: "1",
        column: "10",
      };

      const res = formatter.format(data);
      expect(expected).toEqualIgnoringWhitespace(res);
    });

    test("should format a debug JSON message with a method or function name", () => {
      const header = `"timestamp":"2020-01-10T00:00:00.000Z", "level":"DEBUG"`;
      const position = `"position":{"method":"foo","fileName":"index.ts","row":"1", "column":"10"}`;
      const expected = `{${header}, "prefix":"/api", ${position}, "msg": {"msg": "A message"}}`;

      const formatter = new JSONFormatter();
      const data: LogDataType = {
        level: "debug",
        msg: { msg: "A message" },
        prefix: "/api",
        fileName: "index.ts",
        row: "1",
        column: "10",
        method: "foo",
      };

      const res = formatter.format(data);
      expect(expected).toEqualIgnoringWhitespace(res);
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
      const parsedJSON = JSON.parse(res);
      expect(parsedJSON).toHaveProperty("msg.errorName");
      expect(parsedJSON).toHaveProperty("msg.errorMessage");
      expect(parsedJSON).toHaveProperty("msg.stackTrace");
      expect(parsedJSON).not.toHaveProperty("msg.errorCause");
    });

    test("should format an error message as JSON containing the error's 'cause'", () => {
      const error = new Error("Formatting error", {
        cause: new Error("Root error"),
      });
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
      const parsedJSON = JSON.parse(res);
      expect(parsedJSON).toHaveProperty("msg.errorName");
      expect(parsedJSON).toHaveProperty("msg.errorMessage");
      expect(parsedJSON).toHaveProperty("msg.errorCause");
      expect(parsedJSON).toHaveProperty("msg.stackTrace");
    });
  });
});
