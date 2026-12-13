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

  test("LIFO unwinds four compensated steps newest-first", async () => {
    const redis = createRedis();
    const order: string[] = [];

    const wf = defineWorkflow({
      name: `adv-lifo4-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        for (const n of [1, 2, 3, 4]) {
          await step(
            `s${n}`,
            async () => {
              order.push(`fwd:${n}`);
              return { n };
            },
            {
              compensate: async ({ result }) => {
                order.push(`comp:${result?.n}`);
              },
            },
          );
        }

        await step("boom", async ({ fail }) => {
          fail(new Error("done"));
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("done");
    expect(order).toEqual([
      "fwd:1",
      "fwd:2",
      "fwd:3",
      "fwd:4",
      "comp:4",
      "comp:3",
      "comp:2",
      "comp:1",
    ]);

    await wf.stop();
  });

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

  test("thrown NonRetryableStepError in compensate skips retries", async () => {
    const redis = createRedis();
    let attempts = 0;

    const wf = defineWorkflow({
      name: `adv-comp-nre-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 3,
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            attempts++;
            throw new NonRetryableStepError("hard undo");
          },
        });

        throw new Error("forward fail");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(attempts).toBe(1);
    expect(execution.error).toBe("forward fail");
    expect(execution.errorName).toBe("Error");
    expect(execution.compensationError).toBe("hard undo");
    expect(execution.compensationErrorName).toBe("NonRetryableStepError");

    await wf.stop();
  });

  test("resume rejected while status is compensating", async () => {
    const redis = createRedis();
    let hang = true;

    const wf = defineWorkflow({
      name: `adv-resume-comping-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            while (hang) {
              await sleep(10);
            }
          },
        });

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "compensating");

    await expect(wf.resume(executionId)).rejects.toThrow(
      "cannot be resumed after compensation",
    );

    hang = false;
    await waitStatus(wf, executionId, "failed");
    await wf.stop();
  });

  test("resume allowed when completed steps had no compensate option", async () => {
    const redis = createRedis();
    let attempts = 0;

    const wf = defineWorkflow({
      name: `adv-resume-no-opt-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("prior", async () => "cached");

        const value = await step("once", async () => {
          attempts++;

          if (attempts === 1) throw new Error("boom");

          return "ok";
        });

        return value;
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");

    await wf.resume(executionId);
    const execution = await waitStatus(wf, executionId, "completed");

    expect(execution.result).toBe("ok");
    expect(attempts).toBe(2);

    await wf.stop();
  });

  test("onFail fires after the unwind with the forward error", async () => {
    const redis = createRedis();
    const order: string[] = [];
    const failures: { error: string; compensationError?: string }[] = [];

    const wf = defineWorkflow({
      name: `adv-onfail-ok-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      hooks: {
        onFail: async ({ executionId, error, compensationError }) => {
          const execution = await wf.get(executionId);
          order.push(`onFail:${execution.status}`);
          failures.push({
            error: error.message,
            compensationError: compensationError?.message,
          });
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            order.push("compensate");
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

    expect(order).toEqual(["compensate", "onFail:failed"]);
    expect(failures).toEqual([
      { error: "original", compensationError: undefined },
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

  test("cancel mid-handler records completed step and compensates", async () => {
    const redis = createRedis();
    const order: string[] = [];
    let executionId = "";
    let laterRan = false;

    const wf = defineWorkflow({
      name: `adv-mid-handler-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "create",
          async () => {
            order.push("create-start");
            await wf.cancel(executionId);
            order.push("create-end");
            return { id: "x" };
          },
          {
            compensate: async ({ result }) => {
              order.push(`undo:${result?.id}`);
            },
          },
        );

        await step("later", async () => {
          laterRan = true;
        });
      },
    });

    const started = await wf.start({});
    executionId = started.executionId;

    const execution = await waitStatus(wf, executionId, "cancelled");

    expect(execution.steps.some((s) => s.name === "create")).toBe(true);
    expect(execution.steps.some((s) => s.name === "later")).toBe(false);
    expect(order).toContain("create-end");
    expect(order).toContain("undo:x");
    expect(laterRan).toBe(false);

    await wf.stop();
  });

  test("partial compensate success then later compensate fail reports later compensation error", async () => {
    const redis = createRedis();
    const order: string[] = [];

    const wf = defineWorkflow({
      name: `adv-partial-comp-${crypto.randomUUID()}`,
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
              throw new Error("a undo fail");
            },
          },
        );

        await step(
          "b",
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

        throw new Error("forward");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(order).toEqual(["a", "b", "undo-b", "undo-a"]);
    expect(execution.error).toBe("forward");
    expect(execution.compensationError).toBe("a undo fail");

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

  test("corrupt CompensationStarted.stepIds with phantom id fails closed", async () => {
    const redis = createRedis();
    const order: string[] = [];
    let hang = true;
    const name = `adv-phantom-stepids-${crypto.randomUUID()}`;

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
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");

              while (hang) {
                await sleep(10);
              }
            },
          },
        );

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "compensating");
    await waitFor(() => order.includes("undo-a"));

    const historyKey = `workflow:${name}:history:${executionId}`;
    const raw = await redis.lrange(historyKey, 0, -1);
    await redis.del(historyKey);

    for (const entry of raw) {
      const event = JSON.parse(entry) as { type: string; stepIds?: string[] };

      if (event.type === "CompensationStarted") {
        event.stepIds = ["ghost99"];
      }

      await redis.rpush(historyKey, JSON.stringify(event));
    }

    // History has one writer per lease: the current holder never re-reads
    // it, so hand the corrupted history to the next lease holder.
    await expireLeases(redis);
    hang = false;

    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("boom");
    expect(execution.compensationError).toBe(
      "compensation handlers missing after CompensationStarted",
    );

    await wf.stop();
  });

  test("rows written before compensationError existed read it as null", async () => {
    const redis = createRedis();
    const name = `adv-comp-oldrow-${crypto.randomUUID()}`;

    const wf = defineWorkflow({
      name,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            throw new Error("undo fail");
          },
        });

        throw new Error("forward fail");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");

    const key = `workflow:${name}:meta:${executionId}`;
    await redis.hdel(key, "compensationError", "compensationErrorName");

    const stripped = await wf.get(executionId);

    expect(stripped.error).toBe("forward fail");
    expect(stripped.compensationError).toBeNull();
    expect(stripped.compensationErrorName).toBeNull();

    await redis.hdel(key, "originalErrorName");

    const noName = await wf.get(executionId);

    expect(noName.error).toBe("forward fail");
    expect(noName.errorName).toBe("Error");

    await wf.stop();
  });

  test("cancel races with forward fail near hang step", async () => {
    const redis = createRedis();
    const order: string[] = [];
    const { promise: hang, resolve: releaseHang } =
      Promise.withResolvers<void>();

    const wf = defineWorkflow({
      name: `adv-cancel-fail-race-${crypto.randomUUID()}`,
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

        await step("hang", async ({ fail }) => {
          order.push("hang");
          await hang;
          fail(new Error("race fail"));
        });
      },
    });

    const { executionId } = await wf.start({});
    await waitFor(() => order.includes("hang"));

    await Promise.all([wf.cancel(executionId), Promise.resolve(releaseHang())]);

    await waitFor(async () => {
      const { status } = await wf.get(executionId);
      return status === "cancelled" || status === "failed";
    });

    expect(order.filter((x) => x === "undo-a")).toEqual(["undo-a"]);

    await wf.stop();
  });
});
