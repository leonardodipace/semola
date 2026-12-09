import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { basename, dirname, join } from "node:path";
import { mightThrowSync } from "../../errors/index.js";
import {
  type LogDataType,
  LogLevel,
  type LogLevelType,
} from "../core/types.js";
import { Formatter, isoDateFormat } from "../formatter/index.js";
import { LoggerProvider } from "./index.js";
import type {
  FileProviderOptions,
  SizeBasedPolicyType,
  TimeBasedPolicyType,
} from "./types.js";

beforeAll(() => {
  setSystemTime(new Date("2020-01-10T00:00:00.000Z"));
});

afterAll(() => {
  setSystemTime();
});

type MockProviderResult = {
  msg: string;
  level: 10 | 20 | 30 | 40 | 50 | -1;
};

const DurationUnit = {
  hour: 1000 * 60 * 60,
  day: 1000 * 60 * 60 * 24,
  week: 1000 * 60 * 60 * 24 * 7,
  month: 1000 * 60 * 60 * 24 * 7 * 4.345, // On average 1 month has 4,345 weeks
} as const;

class MockFormatter extends Formatter {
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

class MockFileProvider extends LoggerProvider {
  private readonly filePath: string;

  private counter: number;
  private file: string;
  private policy?: SizeBasedPolicyType | TimeBasedPolicyType;

  public fs: {
    [key: string]: { content: string; birthtime: Date; isJSON: boolean };
  } = {};

  public constructor(file: string, options: FileProviderOptions) {
    super({ formatter: options.formatter, level: options.level });
    this.policy = options.policy;

    this.filePath = file;
    this.counter = 0;
    this.file = this.createNewFileName();
    this.fs[this.file] = {
      content: "",
      birthtime: new Date(),
      isJSON: file.endsWith(".json"),
    };
  }

  public execute(data: LogDataType): MockProviderResult {
    const level = this.getLogLevel();
    const userLevel = LogLevel[data.level];
    if (level > userLevel) return { msg: "", level: -1 };

    const [error, formattedMessage] = mightThrowSync(() => {
      if (this.isJSONFile()) {
        return JSON.stringify({ message: data.msg });
      }

      const { formatter } = this.options;
      return formatter?.format(data) ?? "";
    });

    if (error && error instanceof Error) {
      const { formatter } = this.options;
      const errorMsg = formatter?.formatError(data, error);

      const newContent =
        this.fs[this.file]?.content?.concat(`${errorMsg}\n`) ?? "";

      this.fs[this.file] = {
        content: newContent,
        birthtime: this.fs[this.file]?.birthtime ?? new Date(),
        isJSON: this.fs[this.file]?.isJSON ?? false,
      };
    }

    if (this.canRollFile()) {
      this.counter += 1;
      this.file = this.createNewFileName();
      this.fs[this.file] = {
        content: "",
        birthtime: new Date(),
        isJSON: this.file.endsWith(".json"),
      };
    }

    if (error || !formattedMessage) {
      return { msg: this.fs[this.file]?.content ?? "", level: -1 };
    }
    const newContent =
      this.fs[this.file]?.content?.concat(`${formattedMessage}\n`) ?? "";

    this.fs[this.file] = {
      content: newContent,
      birthtime: this.fs[this.file]?.birthtime ?? new Date(),
      isJSON: this.fs[this.file]?.isJSON ?? false,
    };

    return { msg: this.fs[this.file]?.content ?? "", level: userLevel };
  }

  private canRollFile() {
    if (!this.policy) return false;

    switch (this.policy.type) {
      case "size": {
        if (this.policy.maxSize) {
          return this.getFileSize() >= this.policy.maxSize;
        }

        return this.getFileSize() >= 10;
      }
      case "time": {
        if (!this.fs[this.file]) return false;

        const { duration, instant } = this.policy;
        const creationTimeMs =
          this.fs[this.file]?.birthtime.getTime() ?? Date.now();
        const currenTimeMs = Date.now();
        const diffMs = currenTimeMs - creationTimeMs;

        switch (instant) {
          case "hour":
            return Math.floor(diffMs / DurationUnit.hour) >= duration;
          case "day":
            return Math.floor(diffMs / DurationUnit.day) >= duration;
          case "week":
            return Math.floor(diffMs / DurationUnit.week) >= duration;
          case "month": {
            const birthtime = new Date(creationTimeMs);
            const currentDate = new Date(currenTimeMs);

            const monthsDiff =
              (currentDate.getFullYear() - birthtime.getFullYear()) * 12 +
              (currentDate.getMonth() - birthtime.getMonth());

            const adjustedDiff =
              currentDate.getDate() >= birthtime.getDate()
                ? monthsDiff
                : monthsDiff - 1;

            return adjustedDiff >= duration;
          }
        }
      }
    }
  }

  private getFileSize() {
    return this.fs[this.file]?.content.length ?? 0;
  }

  private isJSONFile() {
    return this.fs[this.file]?.isJSON ?? false;
  }

  private createNewFileName() {
    const fileName = basename(this.filePath);
    const directory = dirname(this.filePath);
    const fileInfo = fileName.split(".");
    const extension = fileInfo.pop();
    const newFileName = [...fileInfo, this.counter, extension].join(".");

    return join(directory, newFileName);
  }
}

function createFileMockProvider(
  file: string,
  level: LogLevelType = "debug",
  policy: TimeBasedPolicyType | SizeBasedPolicyType = { type: "size" },
) {
  return new MockFileProvider(file, {
    level: level,
    formatter: new MockFormatter(isoDateFormat),
    policy,
  });
}

describe("Providers", () => {
  describe("File provider class", () => {
    describe("Time based rolling", () => {
      test("Should create a new file after 1 month starting from february", () => {
        setSystemTime(new Date("2020-02-10T00:00:00.000Z"));

        const mockProvider = createFileMockProvider("file.log", "debug", {
          type: "time",
          duration: 1,
          instant: "month",
        });
        const firstCreatedAt = new Date().toISOString();
        const firstRow: LogDataType = {
          level: "debug",
          msg: `File created at: ${firstCreatedAt}`,
          prefix: "mock",
        };

        mockProvider.execute(firstRow);
        setSystemTime(new Date("2020-03-10T00:00:00.000Z"));

        const secondCreatedAt = new Date().toISOString();
        const secondRow: LogDataType = {
          level: "debug",
          msg: `File created at: ${secondCreatedAt}`,
          prefix: "mock",
        };

        mockProvider.execute(secondRow);

        const firstFile = mockProvider.fs["file.0.log"];
        expect(firstFile).not.toBeFalsy();
        expect(firstFile).toBeObject();
        expect(firstFile?.isJSON).toBeFalse();
        expect(firstFile?.birthtime.toISOString()).toEqual(firstCreatedAt);
        expect(firstFile?.content).not.toBeEmpty();
        expect(firstFile?.content).toEqualIgnoringWhitespace(
          `File created at: ${firstCreatedAt}`,
        );

        const secondFile = mockProvider.fs["file.1.log"];
        expect(secondFile).not.toBeFalsy();
        expect(secondFile).toBeObject();
        expect(secondFile?.isJSON).toBeFalse();
        expect(secondFile?.birthtime.toISOString()).toEqual(secondCreatedAt);
        expect(secondFile?.content).not.toBeEmpty();
        expect(secondFile?.content).toEqualIgnoringWhitespace(
          `File created at: ${secondCreatedAt}`,
        );

        setSystemTime(new Date("2020-01-10T00:00:00.000Z"));
      });

      test("Should create a new file after 15 months", () => {
        const mockProvider = createFileMockProvider("file.log", "debug", {
          type: "time",
          duration: 15,
          instant: "month",
        });
        const firstCreatedAt = new Date().toISOString();
        const firstRow: LogDataType = {
          level: "debug",
          msg: `File created at: ${firstCreatedAt}`,
          prefix: "mock",
        };

        mockProvider.execute(firstRow);
        setSystemTime(new Date("2021-04-10T00:00:00.000Z"));

        const secondCreatedAt = new Date().toISOString();
        const secondRow: LogDataType = {
          level: "debug",
          msg: `File created at: ${secondCreatedAt}`,
          prefix: "mock",
        };

        mockProvider.execute(secondRow);

        const firstFile = mockProvider.fs["file.0.log"];
        expect(firstFile).not.toBeFalsy();
        expect(firstFile).toBeObject();
        expect(firstFile?.isJSON).toBeFalse();
        expect(firstFile?.birthtime.toISOString()).toEqual(firstCreatedAt);
        expect(firstFile?.content).not.toBeEmpty();
        expect(firstFile?.content).toEqualIgnoringWhitespace(
          `File created at: ${firstCreatedAt}`,
        );

        const secondFile = mockProvider.fs["file.1.log"];
        expect(secondFile).not.toBeFalsy();
        expect(secondFile).toBeObject();
        expect(secondFile?.isJSON).toBeFalse();
        expect(secondFile?.birthtime.toISOString()).toEqual(secondCreatedAt);
        expect(secondFile?.content).not.toBeEmpty();
        expect(secondFile?.content).toEqualIgnoringWhitespace(
          `File created at: ${secondCreatedAt}`,
        );

        setSystemTime(new Date("2020-01-10T00:00:00.000Z"));
      });
    });
  });
});
