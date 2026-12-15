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
  test("should successfully call onError() callback", async () => {
    const callable = createRetry({
      input: () => {
        throw new Error("A generic error");
      },
      maxRetries: 0,
      id: "1",
      onError: ({ error, failedAt, id }) => {
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe("A generic error");
        expect(failedAt).toBe(Date.now());
        expect(id).toBe("1");
      },
    });

    const result = await callable();
    expect(result).toMatchObject({ ok: false });
  });

  test("should throw an error when onError() callback is not provided", async () => {
    const callable = createRetry({
      input: () => {
        throw new Error("A generic error");
      },
      maxRetries: 0,
    });

    const [error] = await mightThrow(callable());
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe("A generic error");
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

  test("should rethrow original error when onError() throws", async () => {
    const original = new Error("A generic error");
    const callable = createRetry({
      input: () => {
        throw original;
      },
      maxRetries: 0,
      onError: () => {
        throw new Error("callback failed");
      },
    });

    const [error] = await mightThrow(callable());
    expect(error).toBe(original);
  });

  test("should not call onError() when onFailedAttempt() fails", async () => {
    const original = new Error("A generic error");
    let onErrorCalled = false;
    const callable = createRetry({
      input: () => {
        throw original;
      },
      maxRetries: 2,
      onFailedAttempt: () => {
        throw new Error("callback failed");
      },
      onError: () => {
        onErrorCalled = true;
      },
    });

    const [error] = await mightThrow(callable());
    expect(error).toBe(original);
    expect(onErrorCalled).toBe(false);
  });

  test("should retry any base error when passing an empty list", async () => {
    let called = 0;
    const callable = createRetry({
      input: () => {
        throw new Error("this is an error");
      },
      maxRetries: 3,
      onFailedAttempt: () => {
        called++;
      },
      ignoreErrors: [],
    });

    const [error] = await mightThrow(callable());
    expect(called).toBe(3);
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe("this is an error");
  });

  test("should retry on every errors when passing an empty list", async () => {
    const errorsTypes: ErrorClassType<Error>[] = [Error, RangeError, TypeError];
    const messages = ["generic error", "range error", "type error"];
    const retriedErrorInstances: Error[] = [];
    let state = 0;
    let idx = 0;

    const callable = createRetry({
      input: () => {
        if (state === 0) {
          state++;
          throw new Error(messages[0]);
        }

        if (state === 1) {
          state++;
          throw new RangeError(messages[1]);
        }

        if (state === 2) {
          state = 0;
          throw new TypeError(messages[2]);
        }
      },
      maxRetries: 3,
      retryErrors: [],
      onFailedAttempt: ({ error }) => {
        retriedErrorInstances.push(error);
        idx++;
      },
    });

    await mightThrow(callable());
    expect(idx).toBe(3);

    expect(retriedErrorInstances[0]?.constructor).toBe(errorsTypes[0]);
    expect(retriedErrorInstances[0]?.message).toBe(messages[0]);

    expect(retriedErrorInstances[1]?.constructor).toBe(errorsTypes[1]);
    expect(retriedErrorInstances[1]?.message).toBe(messages[1]);

    expect(retriedErrorInstances[2]?.constructor).toBe(errorsTypes[2]);
    expect(retriedErrorInstances[2]?.message).toBe(messages[2]);
  });
});

describe("Validate attempts", () => {
  test.each([
    -10, -0, 1.5,
  ])("should raise an error when 'maxRetries' is %p", (maxRetries) => {
    const [error] = mightThrowSync(() =>
      createRetry({ input: noop, maxRetries }),
    );

    expect(error).toBeInstanceOf(InvalidRetryError);
  });
});

describe("Validate exponential backoff parameters", () => {
  test.each([
    { optName: "baseDelay", value: -1, reason: "a positive number" },
    { optName: "multiplier", value: 0, reason: "greater than zero" },
    { optName: "maxDelay", value: NaN, reason: "a valid number" },
    { optName: "baseDelay", value: Infinity, reason: "a finite number" },
  ])("should throw when '$optName' is $value", ({ optName, value, reason }) => {
    const [error] = mightThrowSync(() =>
      createRetry({
        input: noop,
        maxRetries: 1,
        backoff: { [optName]: value },
      }),
    );

    expect(error).toBeInstanceOf(InvalidRetryError);
    expect(error?.message).toBe(`Expected '${optName}' to be ${reason}`);
  });

  test("should apply the default and custom backoff to the retry delay", async () => {
    const randomSpy = spyOn(Math, "random").mockReturnValue(1);
    const collectDelays = async (backoff: {
      baseDelay?: number;
      multiplier?: number;
      maxDelay?: number;
    }) => {
      const delays: number[] = [];
      const callable = createRetry({
        input: () => {
          throw new Error("boom");
        },
        maxRetries: 3,
        backoff,
        onFailedAttempt: ({ nextRetryDelayMs }) => {
          delays.push(nextRetryDelayMs);
        },
      });

      await mightThrow(callable());

      return delays;
    };

    try {
      expect(await collectDelays({})).toEqual([1001, 2001, 4001]);
      expect(
        await collectDelays({ baseDelay: 100, multiplier: 3, maxDelay: 500 }),
      ).toEqual([101, 301, 501]);
    } finally {
      randomSpy.mockRestore();
    }
  });
});

describe("Ignoring Errors", () => {
  test("should not retry ignored errors and retry others", async () => {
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
    expect(userDefinedError).toBeInstanceOf(UserDefinedError);
    expect(userDefinedError?.message).toBe("base user defined error class");

    const [specificError] = await mightThrow(callable());
    expect(called).toBe(0);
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
    expect(error?.constructor).toBe(Error);
    expect(error?.message).toBe("do not retry");
    expect(idx).toBe(2);
  });

  test("should ignore a specific error and stop the execution of the function", async () => {
    const errorsTypes: ErrorClassType<Error>[] = [
      UserDefinedError,
      SpecificError,
    ];

    const messages = ["user error", "specific error"];
    let state = 0;
    let idx = 0;

    const callable = createRetry({
      input: () => {
        if (state === 0) {
          state++;
          throw new UserDefinedError(messages[0]);
        }

        if (state === 1) {
          state++;
          throw new TypeError("ignore TypeError");
        }

        if (state === 2) {
          state = 0;
          throw new SpecificError(messages[1]);
        }
      },
      maxRetries: 3,
      retryErrors: [UserDefinedError, SpecificError],
      ignoreErrors: [TypeError],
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
    expect(error?.constructor).toBe(TypeError);
    expect(error?.message).toBe("ignore TypeError");
    expect(idx).toBe(1);
  });
});

describe("Retry on results", () => {
  test("should retry on failed result unless InvalidResultError is ignored", async () => {
    let onFailedCalles = 0;
    const callable = createRetry({
      input: () => {
        return new Response(undefined, { status: 404 });
      },
      retryOnResult: (res) => res.status === 404,
      onFailedAttempt: ({ error }) => {
        expect(error).toBeInstanceOf(InvalidResultError);
        onFailedCalles++;
      },
      maxRetries: 4,
    });

    const [error, result] = await mightThrow(callable());
    expect(result).toBeNull();
    expect(error).toBeInstanceOf(InvalidResultError);
    expect((error as InvalidResultError<Response>).data.status).toBe(404);
    expect(onFailedCalles).toBe(4);

    let ignoredFailedCalls = 0;
    const ignoring = createRetry({
      input: () => new Response(undefined, { status: 404 }),
      retryOnResult: (res) => res.status === 404,
      onFailedAttempt: () => {
        ignoredFailedCalls++;
      },
      ignoreErrors: [InvalidResultError],
      maxRetries: 4,
    });

    const [ignoredError] = await mightThrow(ignoring());
    expect(ignoredError).toBeInstanceOf(InvalidResultError);
    expect(ignoredFailedCalls).toBe(0);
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
    expect(result).toMatchObject({ ok: false });
    expect(error).toBeNull();
    expect(onErrorCalled).toBe(1);
  });
});

describe("Hooks", () => {
  test("hooks receive attempt counts, id and error in order", async () => {
    const callSequence: CallSequence[] = [];
    const onBeforeData: Omit<HookContextType<never>, "error" | "id">[] = [];
    const onAfterData: Omit<HookContextType<never>, "error" | "id">[] = [];
    const onFailedData: Omit<HookContextType<never>, "error" | "id">[] = [];
    const hookContexts: { id: string; message: string }[] = [];

    const callable = createRetry({
      input: () => {
        throw new Error("A generic error");
      },
      beforeRetry: ({ attempt, retriesRemaining, id, error }) => {
        callSequence.push("beforeRetry");
        onBeforeData.push({ attempt, retriesRemaining });
        hookContexts.push({ id, message: error.message });
      },
      onFailedAttempt: ({ attempt, retriesRemaining }) => {
        callSequence.push("onFailedAttempt");
        onFailedData.push({ attempt, retriesRemaining });
      },
      afterRetry: ({ attempt, retriesRemaining, id, error }) => {
        callSequence.push("afterRetry");
        onAfterData.push({ attempt, retriesRemaining });
        hookContexts.push({ id, message: error.message });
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

    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe("A generic error");

    expect(hookContexts).toHaveLength(6);
    expect(
      hookContexts.every(
        (context) =>
          context.id === "1" && context.message === "A generic error",
      ),
    ).toBe(true);

    expect(callSequence).toHaveLength(9);
    expect(callSequence[0]).toBe("beforeRetry");
    expect(callSequence[1]).toBe("onFailedAttempt");
    expect(callSequence[2]).toBe("afterRetry");
  });

  test("should not call onError() when beforeRetry() fails", async () => {
    const original = new Error("A generic error");
    let onErrorCalled = false;
    const callable = createRetry({
      input: () => {
        throw original;
      },
      maxRetries: 2,
      beforeRetry: () => {
        throw new Error("callback failed");
      },
      onError: () => {
        onErrorCalled = true;
      },
    });

    const [error] = await mightThrow(callable());
    expect(error).toBe(original);
    expect(onErrorCalled).toBe(false);
  });

  test("should not call onError() when afterRetry() fails", async () => {
    const original = new Error("A generic error");
    let onErrorCalled = false;
    const callable = createRetry({
      input: () => {
        throw original;
      },
      maxRetries: 2,
      afterRetry: () => {
        throw new Error("callback failed");
      },
      onError: () => {
        onErrorCalled = true;
      },
    });

    const [error] = await mightThrow(callable());
    expect(error).toBe(original);
    expect(onErrorCalled).toBe(false);
  });
});

describe("Life cycle", () => {
  test("should follow the whole life cycle releated to an error", async () => {
    const callSequence: CallSequence[] = [];
    const callable = createRetry({
      maxRetries: 1,
      input: () => {
        callSequence.push("inputFn");
        throw new Error("the error");
      },
      retryOnError: () => {
        callSequence.push("retryOnError");
        return true;
      },
      beforeRetry: () => {
        callSequence.push("beforeRetry");
      },
      onFailedAttempt: () => {
        callSequence.push("onFailedAttempt");
      },
      afterRetry: () => {
        callSequence.push("afterRetry");
      },
      onError: () => {
        callSequence.push("onError");
      },
    });

    await callable();

    expect(callSequence).toHaveLength(7);
    expect(callSequence[0]).toBe("inputFn");
    expect(callSequence[1]).toBe("retryOnError");
    expect(callSequence[2]).toBe("beforeRetry");
    expect(callSequence[3]).toBe("onFailedAttempt");
    expect(callSequence[4]).toBe("afterRetry");
    expect(callSequence[5]).toBe("inputFn");
    expect(callSequence[6]).toBe("onError");
  });

  test("should follow the whole life cycle releated to an invalid result", async () => {
    const callSequence: CallSequence[] = [];
    const callable = createRetry({
      maxRetries: 1,
      input: () => {
        callSequence.push("inputFn");
        return { body: null, status: 404 };
      },
      retryOnResult: ({ body, status }) => {
        callSequence.push("retryOnResult");
        return !body && status === 404;
      },
      retryOnError: () => {
        callSequence.push("retryOnError");
        return true;
      },
      beforeRetry: () => {
        callSequence.push("beforeRetry");
      },
      onFailedAttempt: () => {
        callSequence.push("onFailedAttempt");
      },
      afterRetry: () => {
        callSequence.push("afterRetry");
      },
      onError: () => {
        callSequence.push("onError");
      },
    });

    await callable();

    expect(callSequence).toHaveLength(9);
    expect(callSequence[0]).toBe("inputFn");
    expect(callSequence[1]).toBe("retryOnResult");
    expect(callSequence[2]).toBe("retryOnError");
    expect(callSequence[3]).toBe("beforeRetry");
    expect(callSequence[4]).toBe("onFailedAttempt");
    expect(callSequence[5]).toBe("afterRetry");
    expect(callSequence[6]).toBe("inputFn");
    expect(callSequence[7]).toBe("retryOnResult");
    expect(callSequence[8]).toBe("onError");
  });
});
