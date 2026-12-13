import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { mightThrow, mightThrowSync } from "../errors/index.js";
import { InvalidResultError, InvalidRetryError } from "./errors.js";
import { createRetry } from "./index.js";
import type {
  ErrorClassType,
  HookContextType,
  OnFailedAttemptContextType,
} from "./types.js";

class UserDefinedError extends Error {}
class SpecificError extends UserDefinedError {}
type CallSequence =
  | "inputFn"
  | "retryOnResult"
  | "onFailedAttempt"
  | "beforeRetry"
  | "afterRetry"
  | "onError"
  | "retryOnError";

const instantTimeout = ((fn: () => void) => {
  fn();

  return 0;
}) as unknown as typeof setTimeout;

const noop = () => {};
let timeoutSpy: ReturnType<typeof spyOn<typeof globalThis, "setTimeout">>;

beforeEach(() => {
  setSystemTime(new Date("2020-01-10T00:00:00.000Z"));
  timeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation(
    instantTimeout,
  );
});

afterEach(() => {
  setSystemTime();
  timeoutSpy.mockRestore();
});

describe("Create retry", () => {
  test("should throw an error when onError() callback is not provided", async () => {
    const callable = createRetry({
      input: () => {
        throw new Error("A generic error");
      },
      maxRetries: 0,
    });

    const [error] = await mightThrow(callable());
    expect(error).not.toBeNull();
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe("A generic error");
  });

  test("should successfully call onFailedAttempt() callback", async () => {
    const attempts: OnFailedAttemptContextType<void>[] = [];
    const callable = createRetry({
      input: () => {
        throw new Error("A generic error");
      },
      maxRetries: 3,
      onFailedAttempt: (ctx) => {
        attempts.push(ctx);
      },
    });

    const [err] = await mightThrow(callable());

    expect(attempts).toBeArrayOfSize(3);

    expect(attempts[0]?.attempt).toBe(1);
    expect(attempts[0]?.retriesRemaining).toBe(2);

    expect(attempts[1]?.attempt).toBe(2);
    expect(attempts[1]?.retriesRemaining).toBe(1);

    expect(attempts[2]?.attempt).toBe(3);
    expect(attempts[2]?.retriesRemaining).toBe(0);

    expect(err).not.toBeNull();
    expect(err?.message).toBe("A generic error");
  });

  test("should not retry when retryOnError() callback return false", async () => {
    let counter = 1;
    const attempts: OnFailedAttemptContextType<void>[] = [];
    const callable = createRetry({
      input: () => {
        if (counter === 1) {
          counter++;
          throw new Error("A generic error");
        }

        if (counter === 2) {
          throw new UserDefinedError("User error");
        }
      },
      maxRetries: 3,
      retryOnError: ({ error }) => !(error instanceof UserDefinedError),
      onFailedAttempt: (ctx) => {
        attempts.push(ctx);
      },
    });

    const [err] = await mightThrow(callable());

    expect(attempts).toBeArrayOfSize(1);

    expect(attempts[0]?.attempt).toBe(1);
    expect(attempts[0]?.retriesRemaining).toBe(2);

    expect(err).not.toBeNull();
    expect(err).toBeInstanceOf(UserDefinedError);
    expect(err?.message).toBe("User error");
  });

  test("should return a value after some failed attempts", async () => {
    let counter = 0;
    const attempts: OnFailedAttemptContextType<void>[] = [];

    const callable = createRetry({
      input: () => {
        if (counter <= 2) {
          throw new Error("A generic error");
        }

        return "success";
      },
      maxRetries: 4,
      onFailedAttempt: (ctx) => {
        attempts.push(ctx);
        counter++;
      },
    });

    const [error, result] = await mightThrow(callable());
    expect(attempts).toBeArrayOfSize(3);
    expect(attempts[0]?.attempt).toBe(1);
    expect(attempts[0]?.retriesRemaining).toBe(3);

    expect(attempts[1]?.attempt).toBe(2);
    expect(attempts[1]?.retriesRemaining).toBe(2);

    expect(attempts[2]?.attempt).toBe(3);
    expect(attempts[2]?.retriesRemaining).toBe(1);

    expect(error).toBeNull();
    expect(result).not.toBeNull();
    expect(result).toBeTypeOf("object");
    expect(result).toMatchObject({ ok: true, result: "success" });
  });

  test("should not duplicate retry state when calling the function multiple times", async () => {
    let secondCall = false;
    const attemptsOnFirstCall: OnFailedAttemptContextType<void>[] = [];
    const attemptsOnSecondCall: OnFailedAttemptContextType<void>[] = [];

    const callable = createRetry({
      input: () => {
        throw new Error("A repeating error");
      },
      maxRetries: 2,
      onFailedAttempt: (ctx) => {
        if (!secondCall) {
          attemptsOnFirstCall.push(ctx);
        } else {
          attemptsOnSecondCall.push(ctx);
        }
      },
    });

    await mightThrow(callable());
    secondCall = true;
    await mightThrow(callable());

    expect(attemptsOnFirstCall.length).toBe(attemptsOnSecondCall.length);

    expect(attemptsOnFirstCall[0]?.attempt).toBe(
      attemptsOnSecondCall[0]?.attempt,
    );
    expect(attemptsOnFirstCall[0]?.retriesRemaining).toBe(
      attemptsOnSecondCall[0]?.retriesRemaining,
    );
    expect(attemptsOnFirstCall[0]?.id).not.toBe(attemptsOnSecondCall[0]?.id);

    expect(attemptsOnFirstCall[1]?.attempt).toBe(
      attemptsOnSecondCall[1]?.attempt,
    );
    expect(attemptsOnFirstCall[1]?.retriesRemaining).toBe(
      attemptsOnSecondCall[1]?.retriesRemaining,
    );
    expect(attemptsOnFirstCall[1]?.id).not.toBe(attemptsOnSecondCall[1]?.id);
  });
});

describe("Validate attempts", () => {
  test("should raise an error when passing a negative number", () => {
    const [retryNegativeNumber] = mightThrowSync(() =>
      createRetry({ input: noop, maxRetries: -10 }),
    );

    expect(retryNegativeNumber).toBeDefined();
    expect(retryNegativeNumber).toBeInstanceOf(InvalidRetryError);

    const [retryNegativeZero] = mightThrowSync(() =>
      createRetry({ input: noop, maxRetries: -0 }),
    );

    expect(retryNegativeZero).toBeDefined();
    expect(retryNegativeZero).toBeInstanceOf(InvalidRetryError);

    const [retryNegativeInfinity] = mightThrowSync(() =>
      createRetry({
        input: noop,
        maxRetries: Number.NEGATIVE_INFINITY,
      }),
    );

    expect(retryNegativeInfinity).toBeDefined();
    expect(retryNegativeInfinity).toBeInstanceOf(InvalidRetryError);

    const [secondRetryNegativeInfinity] = mightThrowSync(() =>
      createRetry({
        input: noop,
        maxRetries: -Infinity,
      }),
    );

    expect(secondRetryNegativeInfinity).toBeDefined();
    expect(secondRetryNegativeInfinity).toBeInstanceOf(InvalidRetryError);
  });
});

describe("Validate exponential backoff parameters", () => {
  describe("Backoff options", () => {
    function runCheck(optName: string, value: number) {
      return mightThrowSync(() => {
        const parameter: Record<string, number> = {};
        parameter[optName] = value;

        createRetry({
          input: noop,
          maxRetries: 1,
          backoff: parameter,
        });
      });
    }

    test.each([
      {
        optName: "baseDelay",
      },
      {
        optName: "maxDelay",
      },
      {
        optName: "multiplier",
      },
    ])("should throw when '$optName' is negative", (data) => {
      const [negativeNumberError] = runCheck(data.optName, -1);
      expect(negativeNumberError).not.toBeNull();
      expect(negativeNumberError).toBeInstanceOf(InvalidRetryError);
      expect(negativeNumberError?.message).toBe(
        `Expected '${data.optName}' to be a positive number`,
      );

      const [negativeInfinityError] = runCheck(
        data.optName,
        Number.NEGATIVE_INFINITY,
      );
      expect(negativeInfinityError).not.toBeNull();
      expect(negativeInfinityError).toBeInstanceOf(InvalidRetryError);
      expect(negativeInfinityError?.message).toBe(
        `Expected '${data.optName}' to be a positive number`,
      );

      const [negativeInfinityErrorSecond] = runCheck(data.optName, -Infinity);
      expect(negativeInfinityErrorSecond).not.toBeNull();
      expect(negativeInfinityErrorSecond).toBeInstanceOf(InvalidRetryError);
      expect(negativeInfinityErrorSecond?.message).toBe(
        `Expected '${data.optName}' to be a positive number`,
      );
    });

    test.each([
      { value: 0, message: "to be greater than zero" },
      { value: Number.NaN, message: "to be a valid number" },
      { value: Number.POSITIVE_INFINITY, message: "to be a finite number" },
    ])("should throw when 'baseDelay' is $value", ({ value, message }) => {
      const [error] = runCheck("baseDelay", value);

      expect(error).toBeInstanceOf(InvalidRetryError);
      expect(error?.message).toBe(`Expected 'baseDelay' ${message}`);
    });
  });
});

describe("Ignoring Errors", () => {
  test("should ignore base error classe", async () => {
    let called = 0;
    const callable = createRetry({
      input: () => {
        throw new Error("Ignored generic error");
      },
      onFailedAttempt: () => {
        called++;
      },
      maxRetries: 3,
      ignoreErrors: [Error],
    });

    const [error] = await mightThrow(callable());
    expect(called).toBe(0);
    expect(error).not.toBeNull();
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe("Ignored generic error");
  });

  test("should retry on a specific error", async () => {
    let state = 0;
    let called = 0;
    let onFailedCtx: Record<string, number> = {};
    const callable = createRetry({
      input: () => {
        if (state === 0) {
          state++;
          throw new UserDefinedError("base user defined error class");
        }

        if (state === 1) {
          state++;
          throw new SpecificError("child user defined error class");
        }

        if (state === 2) {
          state = 0;
          throw new TypeError("invalid type");
        }
      },
      maxRetries: 3,
      ignoreErrors: [UserDefinedError, SpecificError],
      onFailedAttempt: ({ retriesRemaining, attempt }) => {
        called++;
        onFailedCtx = { attempt, retriesRemaining };
      },
    });

    const [userDefinedError] = await mightThrow(callable());
    expect(called).toBe(0);
    expect(userDefinedError).not.toBeNull();
    expect(userDefinedError).toBeInstanceOf(UserDefinedError);
    expect(userDefinedError?.message).toBe("base user defined error class");

    const [specificError] = await mightThrow(callable());
    expect(called).toBe(0);
    expect(specificError).not.toBeNull();
    expect(specificError).toBeInstanceOf(SpecificError);
    expect(specificError?.message).toBe("child user defined error class");

    const _ = await mightThrow(callable());
    expect(called).toBe(1);
    expect(onFailedCtx).toMatchObject({ attempt: 1, retriesRemaining: 2 });
  });
});

describe("Retriable Errors", () => {
  test("should retry only over a strict subset of errors", async () => {
    const errorsTypes: ErrorClassType<Error>[] = [RangeError, TypeError];
    const messages = ["range error", "type error"];
    let state = 0;
    let idx = 0;

    const callable = createRetry({
      input: () => {
        if (state === 0) {
          state++;
          throw new RangeError(messages[0]);
        }

        if (state === 1) {
          state++;
          throw new TypeError(messages[1]);
        }

        if (state === 2) {
          state = 0;
          throw new Error("do not retry");
        }
      },
      maxRetries: 3,
      retryErrors: [RangeError, TypeError],
      onFailedAttempt: ({ error }) => {
        const errType = errorsTypes[idx];
        const message = messages[idx];
        if (!errType) return;
        if (!message) return;

        expect(error.constructor).toBe(errType);
        expect(error?.message).toBe(message);
        idx++;
      },
    });

    const [error] = await mightThrow(callable());
    expect(error).not.toBeNull();
    expect(error?.constructor).toBe(Error);
    expect(error?.message).toBe("do not retry");
    expect(idx).toBe(2);
  });
});

describe("Retry on results", () => {
  test("should retry on failed result", async () => {
    let onFailedCalles = 0;
    const callable = createRetry({
      input: () => {
        return new Response(undefined, { status: 404 });
      },
      retryOnResult: (res) => res.status === 404,
      onFailedAttempt: () => {
        onFailedCalles++;
      },
      maxRetries: 4,
    });

    const [error, result] = await mightThrow(callable());
    expect(result).toBeNull();
    expect(error).not.toBeNull();
    expect(error).toBeInstanceOf(InvalidResultError);
    expect((error as InvalidResultError<Response>).data.status).toBe(404);
    expect(onFailedCalles).toBe(4);
  });

  test("should call onError() over invalid results", async () => {
    let onErrorCalled = 0;
    const callable = createRetry({
      input: () => {
        return new Response(undefined, { status: 404 });
      },
      retryOnResult: (res) => res.status === 404,
      onError: ({ error, failedAt, id }) => {
        expect(error).toBeInstanceOf(InvalidResultError);
        expect(failedAt).toBe(Date.now());
        expect(id).toBe("1");

        onErrorCalled++;
      },
      maxRetries: 4,
      id: "1",
    });

    const [error, result] = await mightThrow(callable());
    expect(result).not.toBeNull();
    expect(result).toMatchObject({ ok: false });
    expect(error).toBeNull();
    expect(onErrorCalled).toBe(1);
  });
});

describe("Hooks", () => {
  test("should check how attempts and remaining attempts are calculated", async () => {
    const callSequence: CallSequence[] = [];
    const onBeforeData: Omit<HookContextType<never>, "error" | "id">[] = [];
    const onAfterData: Omit<HookContextType<never>, "error" | "id">[] = [];
    const onFailedData: Omit<HookContextType<never>, "error" | "id">[] = [];

    const callable = createRetry({
      input: () => {
        throw new Error("A generic error");
      },
      beforeRetry: ({ attempt, retriesRemaining }) => {
        callSequence.push("beforeRetry");
        onBeforeData.push({ attempt, retriesRemaining });
      },
      onFailedAttempt: ({ attempt, retriesRemaining }) => {
        callSequence.push("onFailedAttempt");
        onFailedData.push({ attempt, retriesRemaining });
      },
      afterRetry: ({ attempt, retriesRemaining }) => {
        callSequence.push("afterRetry");
        onAfterData.push({ attempt, retriesRemaining });
      },
      maxRetries: 3,
      id: "1",
    });

    const [error] = await mightThrow(callable());
    expect(onBeforeData).toHaveLength(3);
    expect(onAfterData).toHaveLength(3);
    expect(onFailedData).toHaveLength(3);

    expect(onBeforeData[0]?.attempt).toBe(1);
    expect(onBeforeData[0]?.retriesRemaining).toBe(3);

    expect(onFailedData[0]?.attempt).toBe(1);
    expect(onFailedData[0]?.retriesRemaining).toBe(2);

    expect(onAfterData[0]?.attempt).toBe(1);
    expect(onAfterData[0]?.retriesRemaining).toBe(2);

    expect(onBeforeData[1]?.attempt).toBe(2);
    expect(onBeforeData[1]?.retriesRemaining).toBe(2);

    expect(onFailedData[1]?.attempt).toBe(2);
    expect(onFailedData[1]?.retriesRemaining).toBe(1);

    expect(onAfterData[1]?.attempt).toBe(2);
    expect(onAfterData[1]?.retriesRemaining).toBe(1);

    expect(onBeforeData[2]?.attempt).toBe(3);
    expect(onBeforeData[2]?.retriesRemaining).toBe(1);

    expect(onFailedData[2]?.attempt).toBe(3);
    expect(onFailedData[2]?.retriesRemaining).toBe(0);

    expect(onAfterData[2]?.attempt).toBe(3);
    expect(onAfterData[2]?.retriesRemaining).toBe(0);

    expect(error).not.toBeNull();
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe("A generic error");

    expect(callSequence).toHaveLength(9);
    expect(callSequence[0]).toBe("beforeRetry");
    expect(callSequence[1]).toBe("onFailedAttempt");
    expect(callSequence[2]).toBe("afterRetry");
  });
});
