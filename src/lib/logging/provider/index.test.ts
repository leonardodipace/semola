import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LogDataType } from "../core/types.js";
import { Formatter, isoDateFormat } from "../formatter/index.js";
import { ConsoleProvider, FileProvider } from "./index.js";

class MessageFormatter extends Formatter {
  public format(logData: LogDataType): string {
    if (typeof logData.msg === "object") {
      return JSON.stringify(logData);
    }

    return `${logData.msg}`;
  }

  public formatError(_logData: LogDataType, error: Error): string {
    return `${error.name} => ${error.message}`;
  }
}

const formatter = new MessageFormatter(isoDateFormat);

const createLogData = (level: LogDataType["level"], msg: string) => {
  const data: LogDataType = { level, msg, prefix: "mock" };

  return data;
};

const createCircularLogData = () => {
  const data: LogDataType = { level: "debug", msg: {}, prefix: "mock" };
  data.msg = data;

  return data;
};

describe("ConsoleProvider", () => {
  test("should skip logs below the configured level and route others by level", () => {
    const debugSpy = spyOn(console, "debug").mockImplementation(() => {});
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});

    const provider = new ConsoleProvider({ level: "info", formatter });
    provider.execute(createLogData("debug", "hidden"));
    provider.execute(createLogData("warning", "visible"));

    expect(debugSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith("visible");

    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const strict = new ConsoleProvider({ level: "critical", formatter });
    strict.execute(createLogData("warning", "hidden"));
    strict.execute(createLogData("error", "hidden"));

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();

    debugSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  test("should print the formatted error when formatting fails", () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});

    const provider = new ConsoleProvider({ level: "debug", formatter });
    provider.execute(createCircularLogData());

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[0]).toStartWith("TypeError => ");

    errorSpy.mockRestore();
  });
});

describe("FileProvider", () => {
  let directory = "";

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "semola-logging-"));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const readLog = (name: string) => {
    return readFileSync(join(directory, name), "utf8");
  };

  test("should append formatted lines and skip logs below the configured level", () => {
    const provider = new FileProvider(join(directory, "app.log"), {
      level: "info",
      formatter,
    });

    provider.execute(createLogData("debug", "hidden"));
    provider.execute(createLogData("info", "first"));
    provider.execute(createLogData("error", "second"));

    expect(readLog("app.0.log")).toBe("first\nsecond\n");
  });

  test("should write JSON lines for .json files", () => {
    const provider = new FileProvider(join(directory, "app.json"), {
      level: "debug",
      formatter,
    });

    provider.execute(createLogData("info", "hello"));

    const line = JSON.parse(readLog("app.0.json"));
    expect(line).toMatchObject({ level: "info", message: "hello" });
  });

  test("should roll to a new file once the size limit is reached", () => {
    const provider = new FileProvider(join(directory, "app.log"), {
      level: "debug",
      formatter,
      policy: { type: "size", maxSize: 10 },
    });

    provider.execute(createLogData("debug", "a long first message"));
    provider.execute(createLogData("debug", "two"));
    provider.execute(createLogData("debug", "three"));

    expect(readLog("app.0.log")).toBe("a long first message\n");
    expect(readLog("app.1.log")).toBe("two\nthree\n");
  });

  test("should roll at 10 MB when no size limit is given", () => {
    const provider = new FileProvider(join(directory, "app.log"), {
      formatter,
    });

    writeFileSync(join(directory, "app.0.log"), "");
    truncateSync(join(directory, "app.0.log"), 10 * 1024 * 1024 - 1);

    provider.execute(createLogData("debug", "fits"));
    expect(existsSync(join(directory, "app.1.log"))).toBe(false);

    provider.execute(createLogData("debug", "rolled"));
    expect(readLog("app.1.log")).toBe("rolled\n");
  });

  test("should continue from the highest numbered file after a restart", () => {
    writeFileSync(join(directory, "app.2.log"), "older\n");
    writeFileSync(join(directory, "app.10.log"), "newest\n");
    writeFileSync(join(directory, "app.1.99.log"), "");
    writeFileSync(join(directory, "other.99.log"), "");

    const provider = new FileProvider(join(directory, "app.log"), {
      formatter,
    });

    provider.execute(createLogData("debug", "after restart"));

    expect(readLog("app.10.log")).toBe("newest\nafter restart\n");
  });

  test("should not throw on construction when the folder cannot be listed", () => {
    writeFileSync(join(directory, "blocker"), "");

    expect(() => {
      new FileProvider(join(directory, "blocker", "app.log"), { formatter });
    }).not.toThrow();
  });

  test("should write the formatted error when formatting fails", () => {
    const provider = new FileProvider(join(directory, "app.log"), {
      level: "debug",
      formatter,
    });

    provider.execute(createCircularLogData());

    expect(readLog("app.0.log")).toStartWith("TypeError => ");
  });
});
