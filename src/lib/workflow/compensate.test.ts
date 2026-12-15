import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  defineWorkflow,
  NonRetryableStepError,
  type Workflow,
} from "./index.js";
import {
  beforeCommit,
  closeRedis,
  createRedis,
  expireLeases,
  resetRedis,
  SEMOLA_REDIS_URL,
} from "./integration-helpers.js";

const sleep = (ms: number) => Bun.sleep(ms);

const waitFor = async (
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
) => {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;

    await sleep(5);
  }

  throw new Error("waitFor timeout");
};

const waitStatus = async <TInput, TResult>(
  wf: Workflow<TInput, TResult>,
  executionId: string,
  status: string,
  timeoutMs = 3000,
) => {
  await waitFor(async () => {
    const execution = await wf.get(executionId);
    return execution.status === status;
  }, timeoutMs);

  return wf.get(executionId);
};

const fast = {
  pollInterval: 10,
  lockTTL: 200,
  retryBackoff: { baseDelay: 10, multiplier: 2, maxDelay: 40 },
};

describe.skipIf(!SEMOLA_REDIS_URL)("workflow compensate adversarial", () => {
  beforeEach(resetRedis);
  afterEach(closeRedis);

  test("a failing step's own compensate runs first with completed false", async () => {
    const redis = createRedis();
    const order: string[] = [];
    const seen: { completed: boolean; result: unknown }[] = [];

    const wf = defineWorkflow({
      name: `adv-fail-fwd-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "ok",
          async () => {
            order.push("ok");
            return "ok";
          },
          {
            compensate: async ({ completed, result }) => {
              order.push("undo-ok");
              seen.push({ completed, result });
            },
          },
        );

        await step(
          "fragile",
          async () => {
            order.push("fragile");
            throw new Error("fragile boom");
          },
          {
            compensate: async ({ completed, result }) => {
              order.push("undo-fragile");
              seen.push({ completed, result });
            },
          },
        );
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("fragile boom");
    expect(order).toEqual(["ok", "fragile", "undo-fragile", "undo-ok"]);
    expect(seen).toEqual([
      { completed: false, result: undefined },
      { completed: true, result: "ok" },
    ]);

    await wf.stop();
  });

  test("a never-started step is not undone", async () => {
    const redis = createRedis();
    const order: string[] = [];

    const wf = defineWorkflow({
      name: `adv-never-started-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("a", async () => order.push("a"), {
          compensate: async () => {
            order.push("undo-a");
          },
        });

        await step("b", async () => {
          throw new Error("b failed");
        });

        await step("c", async () => order.push("c"), {
          compensate: async () => {
            order.push("undo-c");
          },
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("b failed");
    expect(order).toEqual(["a", "undo-a"]);

    await wf.stop();
  });

  test("onFail reports the undo error as compensationError after a forward fail", async () => {
    const redis = createRedis();
    const failures: { error: string; compensationError?: string }[] = [];

    const wf = defineWorkflow({
      name: `adv-onfail-comp-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      hooks: {
        onFail: ({ error, compensationError }) => {
          failures.push({
            error: error.message,
            compensationError: compensationError?.message,
          });
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            throw new Error("comp err");
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("original"));
        });
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");
    await waitFor(() => failures.length > 0);

    expect(failures).toEqual([
      { error: "original", compensationError: "comp err" },
    ]);

    await wf.stop();
  });

  test("onFail reports the undo error as error when a cancel-driven unwind fails", async () => {
    const redis = createRedis();
    const failures: { error: string; compensationError?: string }[] = [];

    const wf = defineWorkflow({
      name: `adv-onfail-cancel-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      hooks: {
        onFail: ({ error, compensationError }) => {
          failures.push({
            error: error.message,
            compensationError: compensationError?.message,
          });
        },
      },
      handler: async ({ step, sleep: durableSleep }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            throw new Error("comp err");
          },
        });

        await durableSleep(50_000);
      },
    });

    const { executionId } = await wf.start({});

    await waitFor(async () => {
      const execution = await wf.get(executionId);
      return execution.steps.some((s) => s.name === "create");
    });

    await wf.cancel(executionId);
    await waitStatus(wf, executionId, "failed");
    await waitFor(() => failures.length > 0);

    expect(failures).toEqual([
      { error: "comp err", compensationError: undefined },
    ]);

    await wf.stop();
  });

  test("compensate receives workflow input and step result", async () => {
    const redis = createRedis();
    let seenInput: unknown;
    let seenResult: unknown;

    const wf = defineWorkflow<{ userId: string }, void>({
      name: `adv-ctx-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ input, step }) => {
        await step(
          "create",
          async () => ({ accountId: `acc-${input.userId}` }),
          {
            compensate: async ({ input: compInput, result }) => {
              seenInput = compInput;
              seenResult = result;
            },
          },
        );

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({ userId: "u42" });
    await waitStatus(wf, executionId, "failed");

    expect(seenInput).toEqual({ userId: "u42" });
    expect(seenResult).toEqual({ accountId: "acc-u42" });

    await wf.stop();
  });

  test("successful compensate unwind keeps original forward error", async () => {
    const redis = createRedis();

    const wf = defineWorkflow({
      name: `adv-orig-err-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("a", async () => 1, {
          compensate: async () => {},
        });
        await step("b", async () => 2, {
          compensate: async () => {},
        });

        throw new Error("keep me");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("keep me");
    expect(execution.compensationError).toBeNull();
    expect(execution.failedAt).not.toBeNull();
    expect(execution.cancelledAt).toBeNull();

    await wf.stop();
  });

  test("cancel while a step is in flight undoes that step", async () => {
    const redis = createRedis();
    const order: string[] = [];
    let runningUndo: boolean | undefined;
    let released = false;

    const wf = defineWorkflow({
      name: `adv-abort-incomplete-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "done",
          async () => {
            order.push("done");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-done");
            },
          },
        );

        await step(
          "running",
          async () => {
            order.push("running");

            while (!released) {
              await sleep(10);
            }

            throw new NonRetryableStepError("released");
          },
          {
            compensate: async ({ completed }) => {
              order.push("undo-running");
              runningUndo = completed;
            },
          },
        );
      },
    });

    const { executionId } = await wf.start({});
    await waitFor(() => order.includes("running"));
    await wf.cancel(executionId);
    released = true;

    await waitStatus(wf, executionId, "cancelled");

    expect(order).toEqual(["done", "running", "undo-running", "undo-done"]);
    expect(runningUndo).toBe(false);

    await wf.stop();
  });

  test("nondeterminism during compensate collect does not partial-unwind", async () => {
    const redis = createRedis();
    const order: string[] = [];
    let renameSecond = false;

    const wf = defineWorkflow({
      name: `adv-collect-nondet-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");
            },
          },
        );

        let secondName = "b";

        if (renameSecond) {
          secondName = "b-renamed";
        }

        await step(
          secondName,
          async () => {
            order.push("b");
            return 2;
          },
          {
            compensate: async () => {
              order.push("undo-b");
            },
          },
        );

        renameSecond = true;
        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    // The diverged replay is caught before any undo runs.
    expect(execution.error).toBe("boom");
    expect(execution.compensationError).toBe(
      'nondeterminism: step a1 expected "b", got "b-renamed"',
    );
    expect(order).toEqual(["a", "b"]);
    expect(order).not.toContain("undo-a");
    expect(order).not.toContain("undo-b");

    await wf.stop();
  });

  test("missing compensate handlers after CompensationStarted fail closed", async () => {
    const redis = createRedis();
    const order: string[] = [];
    let dropCompensate = false;

    // The deploy that drops the handler lands once the unwind is recorded.
    beforeCommit(({ events }) => {
      if (events?.some((event) => event.type === "CompensationStarted")) {
        dropCompensate = true;
      }
    });

    const wf = defineWorkflow({
      name: `adv-missing-comp-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        let options: { compensate: () => Promise<void> } | undefined = {
          compensate: async () => {
            order.push("undo");
          },
        };

        if (dropCompensate) {
          options = undefined;
        }

        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          options,
        );

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("boom");
    expect(execution.compensationError).toBe(
      "compensation handlers missing after CompensationStarted",
    );
    expect(order).toEqual(["a"]);
    expect(order).not.toContain("undo");

    await wf.stop();
  });

  test("compensate added after CompensationStarted is not run", async () => {
    const redis = createRedis();
    const order: string[] = [];
    let hangA = true;
    let compensateB = false;

    const wf = defineWorkflow({
      name: `adv-extra-comp-after-start-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");

              while (hangA) {
                await sleep(10);
              }
            },
          },
        );

        let bOptions: { compensate: () => Promise<void> } | undefined;

        if (compensateB) {
          bOptions = {
            compensate: async () => {
              order.push("undo-b");
            },
          };
        }

        await step(
          "b",
          async () => {
            order.push("b");
            return 2;
          },
          bOptions,
        );

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "compensating");
    await waitFor(() => order.includes("undo-a"));

    compensateB = true;
    hangA = false;

    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("boom");
    expect(order).toEqual(["a", "b", "undo-a"]);
    expect(order).not.toContain("undo-b");

    await wf.stop();
  });

  test("corrupt StepCompleted result before collect skips partial unwind", async () => {
    const redis = createRedis();
    const order: string[] = [];
    const name = `adv-corrupt-result-${crypto.randomUUID()}`;
    let gateEntered = false;
    let releaseFail: (() => void) | undefined;
    const failGate = new Promise<void>((resolve) => {
      releaseFail = resolve;
    });

    const wf = defineWorkflow({
      name,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return { id: 1 };
          },
          {
            compensate: async () => {
              order.push("undo-a");
            },
          },
        );

        await step(
          "b",
          async () => {
            order.push("b");
            return { id: 2 };
          },
          {
            compensate: async () => {
              order.push("undo-b");
            },
          },
        );

        await step("gate", async ({ fail }) => {
          gateEntered = true;
          await failGate;
          fail(new Error("boom"));
        });
      },
    });

    const { executionId } = await wf.start({});

    // The gate's StepStarted is committed before it runs, so history is
    // quiet while it is rewritten below.
    await waitFor(() => gateEntered);

    const historyKey = `workflow:${name}:history:${executionId}`;
    const raw = await redis.lrange(historyKey, 0, -1);
    await redis.del(historyKey);

    for (const entry of raw) {
      const event = JSON.parse(entry) as {
        type: string;
        stepName?: string;
        result?: string;
      };

      if (event.type === "StepCompleted") {
        if (event.stepName === "a") {
          event.result = "{not-json";
        }
      }

      await redis.rpush(historyKey, JSON.stringify(event));
    }

    // History has one writer per lease: the current holder never re-reads
    // it, so hand the corrupted history to the next lease holder.
    await expireLeases(redis);
    releaseFail?.();

    const execution = await waitStatus(wf, executionId, "failed");

    // The old holder's "boom" is fenced off; the next holder diverges.
    expect(execution.error).toBe("Unable to deserialize step a");
    expect(order).not.toContain("undo-a");
    expect(order).not.toContain("undo-b");

    await wf.stop();
  });

  test("onError errorHistory lists each failed undo attempt", async () => {
    const redis = createRedis();
    const histories: string[][] = [];
    let attempts = 0;

    const wf = defineWorkflow({
      name: `adv-onerror-hist-${crypto.randomUUID()}`,
      redis,
      pollInterval: 5,
      lockTTL: 40,
      retries: 2,
      retryBackoff: { baseDelay: 5, multiplier: 1, maxDelay: 5 },
      hooks: {
        onError: ({ stepName, errorHistory }) => {
          if (stepName === "undo:create") {
            histories.push(errorHistory.map((entry) => entry.error));
          }
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            attempts++;
            throw new Error(`undo fail ${attempts}`);
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("original"));
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed", 8000);

    expect(attempts).toBe(3);
    expect(execution.error).toBe("original");
    expect(execution.compensationError).toBe("undo fail 3");
    expect(histories.length).toBe(1);
    expect(histories[0]).toEqual(["undo fail 1", "undo fail 2", "undo fail 3"]);

    await wf.stop();
  });
});
