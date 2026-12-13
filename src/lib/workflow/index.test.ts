import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mightThrow } from "../errors/index.js";
import { WorkflowEngine } from "./engine.js";
import {
  cancelWorkflow,
  DuplicateWorkflowError,
  defineWorkflow,
  getWorkflow,
  type HistoryEvent,
  listWorkflows,
  NonRetryableStepError,
  NotFoundError,
  type Workflow,
  type WorkflowErrorClass,
  type WorkflowOptions,
  WorkflowStoreError,
} from "./index.js";
import {
  beforeCommit,
  beforeExtendLease,
  beforeReleaseLease,
  closeRedis,
  createRedis,
  eventTypes,
  expireLeases,
  failNext,
  resetRedis,
  SEMOLA_REDIS_URL,
} from "./integration-helpers.js";
import {
  CANCEL_EXECUTION,
  RESUME_EXECUTION,
  TRIM_IF_MEMBER,
  WorkflowStore,
} from "./store.js";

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

const awaitStartSync = async <T>(promise: Promise<T>, timeoutMs = 3000) => {
  const start = Date.now();
  let settled: T | undefined;
  let done = false;

  void promise.then((value) => {
    settled = value;
    done = true;
  });

  while (Date.now() - start < timeoutMs) {
    if (done) return settled as T;

    await sleep(5);
  }

  throw new Error("awaitStartSync timeout");
};

const untilAborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();

    signal.addEventListener("abort", () => resolve(), { once: true });
  });

const eventAttempts = async (
  redis: Bun.RedisClient,
  name: string,
  executionId: string,
  type: "StepStarted" | "StepFailed",
) =>
  (await new WorkflowStore(redis, name).loadHistory(executionId))
    .map((raw) => JSON.parse(raw) as { type: string; attempt?: number })
    .filter((event) => event.type === type)
    .map((event) => event.attempt);

const fast = {
  pollInterval: 10,
  lockTTL: 200,
  retryBackoff: { baseDelay: 10, multiplier: 2, maxDelay: 40 },
};

class CardDeclinedError extends Error {
  public override name = "CardDeclinedError";
}

// Another process polling the same workflow. One process never runs more
// than `concurrency` handlers, so only replicas can break a shared cap.
const replica = <TInput, TResult>(
  options: WorkflowOptions<TInput, TResult>,
) => {
  const engine = new WorkflowEngine(
    options,
    new WorkflowStore(options.redis, options.name),
  );

  engine.start();
  return engine;
};

const failOnce = (name: string, redis: Bun.RedisClient) => {
  let attempts = 0;

  return defineWorkflow({
    name,
    redis,
    ...fast,
    retries: 0,
    retentionTTL: 60_000,
    handler: async ({ step }) => {
      const value = await step("once", async () => {
        attempts++;

        if (attempts === 1) throw new Error("boom");

        return "ok";
      });

      return value;
    },
  });
};

describe.skipIf(!SEMOLA_REDIS_URL)("workflow", () => {
  beforeEach(resetRedis);
  afterEach(closeRedis);

  test("happy path multi-step completes", async () => {
    const redis = createRedis();
    const calls: string[] = [];

    const wf = defineWorkflow<{ value: number }, number>({
      name: `happy-${crypto.randomUUID()}`,
      redis,
      ...fast,
      handler: async ({ input, step }) => {
        const a = await step("double", async () => {
          calls.push("double");
          return input.value * 2;
        });

        const b = await step("add", async () => {
          calls.push("add");
          return a + 1;
        });

        return b;
      },
    });

    const { executionId } = await wf.start({ value: 21 });
    const execution = await waitStatus(wf, executionId, "completed");

    expect(execution.result).toBe(43);
    expect(execution.steps.map((s) => s.name)).toEqual(["double", "add"]);
    expect(Number.isFinite(execution.completedAt)).toBe(true);

    for (const step of execution.steps) {
      expect(Number.isFinite(step.completedAt)).toBe(true);
    }

    expect(calls).toEqual(["double", "add"]);

    await wf.stop();
  });

  test("completed step not re-executed on reclaim", async () => {
    const redis = createRedis();
    const counts = { first: 0, second: 0 };
    const name = `persist-${crypto.randomUUID()}`;
    let crashed = false;

    const make = () =>
      defineWorkflow({
        name,
        redis,
        ...fast,
        handler: async ({ step }) => {
          await step("first", async () => {
            counts.first++;
            return 1;
          });

          await step("second", async ({ signal }) => {
            if (!crashed) {
              crashed = true;
              await untilAborted(signal);
              throw new Error("crashed");
            }

            counts.second++;
            return 2;
          });

          return "ok";
        },
      });

    const wf1 = make();
    const { executionId } = await wf1.start({});

    await waitFor(() => crashed);
    await expireLeases(redis);
    await wf1.stop();

    const wf2 = make();
    const execution = await waitStatus(wf2, executionId, "completed");

    expect(execution.result).toBe("ok");
    expect(counts).toEqual({ first: 1, second: 1 });

    await wf2.stop();
  });

  test("crash mid-step re-executes then continues", async () => {
    const redis = createRedis();
    const name = `crash-act-${crypto.randomUUID()}`;
    let attempts = 0;

    const make = () =>
      defineWorkflow({
        name,
        redis,
        ...fast,
        handler: async ({ step }) => {
          await step("fragile", async ({ signal }) => {
            attempts++;

            if (attempts === 1) {
              await untilAborted(signal);
              throw new Error("crashed");
            }

            return "done";
          });

          return attempts;
        },
      });

    const wf1 = make();
    const { executionId } = await wf1.start({});

    await waitFor(() => attempts === 1);
    await expireLeases(redis);
    await wf1.stop();

    const wf2 = make();
    const execution = await waitStatus(wf2, executionId, "completed");

    expect(execution.result).toBe(2);
    // The interrupted attempt runs again under the same number.
    expect(
      await eventAttempts(redis, name, executionId, "StepStarted"),
    ).toEqual([1, 1]);

    await wf2.stop();
  });

  test("lease lost mid-step and reclaimed by the same process still records failures and honors retries", async () => {
    const redis = createRedis();
    const name = `lost-lease-${crypto.randomUUID()}`;
    const abortedAtStart: boolean[] = [];

    const wf = defineWorkflow({
      name,
      redis,
      ...fast,
      retries: 2,
      handler: async ({ step }) => {
        await step("fragile", async ({ signal }) => {
          abortedAtStart.push(signal.aborted);

          // The first call hangs until the heartbeat notices the lost lease.
          if (abortedAtStart.length === 1) await untilAborted(signal);

          throw new Error(`boom ${abortedAtStart.length}`);
        });
      },
    });

    const { executionId } = await wf.start({});

    await waitFor(() => abortedAtStart.length === 1);
    await expireLeases(redis);

    const execution = await waitStatus(wf, executionId, "failed");

    // The run that lost the lease records nothing.
    expect(await eventAttempts(redis, name, executionId, "StepFailed")).toEqual(
      [1, 2, 3],
    );
    expect(abortedAtStart).toEqual([false, false, false, false]);
    expect(execution.error).toBe("boom 4");

    await wf.stop();
  });

  test("onEvent marks a step restarted after a lost lease and keeps its first start", async () => {
    const redis = createRedis();
    const name = `on-event-interrupted-${crypto.randomUUID()}`;
    const interruptedAts: (number | undefined)[] = [];
    const completions: (number | undefined)[][] = [];
    let calls = 0;

    const wf = defineWorkflow({
      name,
      redis,
      ...fast,
      hooks: {
        onEvent: (context) => {
          const { event } = context;

          if (event.type === "StepStarted") {
            interruptedAts.push(context.interruptedStepStartedAt);
          }

          if (event.type === "StepCompleted") {
            completions.push([
              context.stepAttempt,
              context.stepFirstStartedAt,
              context.stepStartedAt,
            ]);
          }
        },
      },
      handler: async ({ step }) => {
        await step("fragile", async ({ signal }) => {
          calls++;

          if (calls === 1) await untilAborted(signal);
        });
      },
    });

    const { executionId } = await wf.start({});

    await waitFor(() => calls === 1);
    await expireLeases(redis);
    await waitStatus(wf, executionId, "completed");
    await wf.stop();

    const rows = await new WorkflowStore(redis, name).loadHistory(executionId);
    const history = rows.map((raw) => JSON.parse(raw));
    const [, abandoned, restarted] = history;

    expect(history.map((event) => event.type)).toEqual([
      "WorkflowStarted",
      "StepStarted",
      "StepStarted",
      "StepCompleted",
      "WorkflowCompleted",
    ]);
    expect(interruptedAts).toEqual([undefined, abandoned.timestamp]);
    expect(completions).toEqual([
      [1, abandoned.timestamp, restarted.timestamp],
    ]);
  });

  test("a crashed worker's execution runs again after lockTTL", async () => {
    const redis = createRedis();
    const name = `crash-${crypto.randomUUID()}`;
    const store = new WorkflowStore(redis, name);
    const lockTTL = 100;
    const now = String(Date.now());
    let ranAt = 0;

    await store.createExecution("e1", {
      name,
      status: "pending",
      input: "{}",
      result: "",
      error: "",
      createdAt: now,
      updatedAt: now,
      completedAt: "",
      failedAt: "",
      cancelledAt: "",
      partitionKey: "",
      cancelRequestedAt: "",
    });

    // A worker claims it and dies without heartbeat or release.
    const claimedAt = Date.now();
    expect(await store.claimDue("dead-worker", lockTTL)).toBe("e1");

    const wf = defineWorkflow({
      name,
      redis,
      ...fast,
      lockTTL,
      handler: async ({ step }) => {
        await step("work", async () => {
          ranAt = Date.now();
        });
        return "done";
      },
    });

    const execution = await waitStatus(wf, "e1", "completed");

    expect(execution.result).toBe("done");
    expect(ranAt - claimedAt).toBeGreaterThanOrEqual(lockTTL);

    await wf.stop();
  });

  test("heartbeats keep a step longer than lockTTL leased and in its slot", async () => {
    const redis = createRedis();
    const order: string[] = [];
    let beats = 0;

    // Three heartbeats at 0.4 * lockTTL span more than one lockTTL.
    beforeExtendLease(({ executionId }) => {
      if (executionId === "long") beats++;
    });

    const options: WorkflowOptions<unknown, void> = {
      name: `heartbeat-${crypto.randomUUID()}`,
      redis,
      ...fast,
      lockTTL: 150,
      concurrency: 1,
      handler: async ({ executionId, step }) => {
        await step("work", async () => {
          order.push(`start:${executionId}`);
          await waitFor(() => beats >= 3);
          order.push(`end:${executionId}`);
        });
      },
    };
    const wf = defineWorkflow(options);
    const other = replica(options);

    await wf.start({}, { executionId: "long" });
    await waitFor(() => order.includes("start:long"));
    await wf.start({}, { executionId: "next" });

    await waitStatus(wf, "long", "completed");
    await waitStatus(wf, "next", "completed");

    // A lapsed lease re-runs "long"; a lapsed slot lets "next" in early.
    expect(order).toEqual(["start:long", "end:long", "start:next", "end:next"]);

    await other.stop();
    await wf.stop();
  });

  // The sleep's due time is committed, then the worker dies before release.
  test("a slot is held across durable sleep when the worker crashes before release", async () => {
    const redis = createRedis();
    const lockTTL = 100;
    const order: string[] = [];
    let crashed = false;

    beforeReleaseLease(({ executionId, dueAt }) => {
      if (crashed) return;
      if (executionId !== "crash-sleeper") return;
      if (dueAt <= Date.now() + lockTTL) return;

      crashed = true;
      throw new Error("crashed");
    });

    const wf = defineWorkflow({
      name: `crash-sleep-slot-${crypto.randomUUID()}`,
      redis,
      ...fast,
      concurrency: 1,
      lockTTL,
      handler: async ({ executionId, sleep: durableSleep, step }) => {
        await step("enter", async () => {
          order.push(`enter:${executionId}`);
        });
        await durableSleep(2 * lockTTL);
        await step("exit", async () => {
          order.push(`exit:${executionId}`);
        });
      },
    });

    await wf.start({}, { executionId: "crash-sleeper" });
    await waitFor(() => crashed);
    await expireLeases(redis);
    await wf.start({}, { executionId: "next" });

    await waitStatus(wf, "crash-sleeper", "completed");
    await waitStatus(wf, "next", "completed");

    expect(order).toEqual([
      "enter:crash-sleeper",
      "exit:crash-sleeper",
      "enter:next",
      "exit:next",
    ]);

    await wf.stop();
  });

  test("an internal error mid-run retries after a short delay, not lockTTL", async () => {
    const redis = createRedis();
    const name = `run-error-${crypto.randomUUID()}`;

    const wf = defineWorkflow({
      name,
      redis,
      ...fast,
      lockTTL: 60_000,
      handler: async ({ step }) => {
        await step("work", () => "ok");
        return "done";
      },
    });

    // Only the engine's client fails its history read; polling uses another.
    const observer = createRedis();
    failNext(redis, "LRANGE");

    const { executionId } = await wf.start({});

    await waitFor(async () => {
      const execution = await getWorkflow(observer, { name, executionId });
      return execution.status === "completed";
    }, 1000);

    await wf.stop();
  });

  test("multi-worker concurrency drains without double-complete", async () => {
    const redis = createRedis();
    let runs = 0;
    let completes = 0;

    const wf = defineWorkflow({
      name: `multi-${crypto.randomUUID()}`,
      redis,
      ...fast,
      concurrency: 3,
      hooks: {
        onComplete: () => {
          completes++;
        },
      },
      handler: async ({ step }) => {
        const value = await step("work", async () => {
          runs++;
          await sleep(20);
          return 1;
        });

        return value;
      },
    });

    const started = await Promise.all([
      wf.start({}),
      wf.start({}),
      wf.start({}),
      wf.start({}),
    ]);

    for (const { executionId } of started) {
      const execution = await waitStatus(wf, executionId, "completed");

      expect(execution.result).toBe(1);
    }

    expect(runs).toBe(4);
    expect(completes).toBe(4);

    await wf.stop();
  });

  test("retries backoff then failed", async () => {
    const redis = createRedis();
    let attempts = 0;
    const retriesSeen: number[] = [];
    const remainingSeen: number[] = [];

    const wf = defineWorkflow({
      name: `retry-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 2,
      hooks: {
        onRetry: (ctx) => {
          retriesSeen.push(ctx.attempt);
          remainingSeen.push(ctx.retriesRemaining);
        },
      },
      handler: async ({ step }) => {
        await step("flaky", async () => {
          attempts++;
          throw new Error("boom");
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toContain("boom");
    expect(attempts).toBe(3);
    expect(retriesSeen.length).toBe(2);
    expect(remainingSeen).toEqual([2, 1]);

    await wf.stop();
  });

  test("fail() is non-retryable", async () => {
    const redis = createRedis();
    let attempts = 0;

    const wf = defineWorkflow({
      name: `fail-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 5,
      handler: async ({ step }) => {
        await step("nope", async ({ fail }) => {
          attempts++;
          fail(new Error("hard stop"));
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("hard stop");
    expect(attempts).toBe(1);

    await wf.stop();
  });

  test("synchronous throws from steps and compensations are step failures", async () => {
    const redis = createRedis();
    let attempts = 0;
    let undone = 0;

    const wf = defineWorkflow({
      name: `sync-throw-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 1,
      handler: async ({ step }) => {
        await step("flaky", () => {
          attempts++;
          if (attempts === 1) throw new Error("sync boom");
          return "ok";
        });
        await step("undoable", () => "made", {
          compensate: ({ fail }) => {
            undone++;
            fail(new Error("undo refused"));
          },
        });
        await step("stop", ({ fail }) => fail(new Error("hard stop")));
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(attempts).toBe(2);
    expect(undone).toBe(1);
    expect(execution.error).toBe("hard stop");
    expect(execution.compensationError).toBe("undo refused");

    await wf.stop();
  });

  test("partitionBy caps executions sharing a key across replicas", async () => {
    const redis = createRedis();
    let concurrent = 0;
    let maxConcurrent = 0;

    const options: WorkflowOptions<{ key: string }, void> = {
      name: `part-${crypto.randomUUID()}`,
      redis,
      ...fast,
      concurrency: 1,
      partitionBy: (input) => input.key,
      handler: async ({ step }) => {
        await step("work", async () => {
          concurrent++;
          maxConcurrent = Math.max(maxConcurrent, concurrent);
          await sleep(50);
          concurrent--;
        });
      },
    };
    const wf = defineWorkflow(options);
    const other = replica(options);

    await wf.start({ key: "shared" }, { executionId: "p-a" });
    await wf.start({ key: "shared" }, { executionId: "p-b" });

    await waitStatus(wf, "p-a", "completed");
    await waitStatus(wf, "p-b", "completed");

    expect(maxConcurrent).toBe(1);

    await other.stop();
    await wf.stop();
  });

  test("global concurrency caps executions across replicas", async () => {
    const redis = createRedis();
    let concurrent = 0;
    let maxConcurrent = 0;

    const options: WorkflowOptions<unknown, void> = {
      name: `global-conc-${crypto.randomUUID()}`,
      redis,
      ...fast,
      concurrency: 1,
      handler: async ({ step }) => {
        await step("work", async () => {
          concurrent++;
          maxConcurrent = Math.max(maxConcurrent, concurrent);
          await sleep(50);
          concurrent--;
        });
      },
    };
    const wf = defineWorkflow(options);
    const other = replica(options);

    await wf.start({}, { executionId: "g-a" });
    await wf.start({}, { executionId: "g-b" });

    await waitStatus(wf, "g-a", "completed");
    await waitStatus(wf, "g-b", "completed");

    expect(maxConcurrent).toBe(1);

    await other.stop();
    await wf.stop();
  });

  // The poller is free while an execution sleeps, so one process is enough
  // to see a second execution get in if the slot were let go.
  test("global concurrency slot is held across durable sleep", async () => {
    const redis = createRedis();
    let active = 0;
    let maxActive = 0;

    const wf = defineWorkflow({
      name: `global-sleep-${crypto.randomUUID()}`,
      redis,
      ...fast,
      concurrency: 1,
      lockTTL: 40,
      handler: async ({ sleep: durableSleep, step }) => {
        await step("enter", async () => {
          active++;
          maxActive = Math.max(maxActive, active);
        });
        await durableSleep(200);
        await step("exit", async () => {
          active--;
        });
        return "done";
      },
    });

    await wf.start({}, { executionId: "gs-1" });
    await wf.start({}, { executionId: "gs-2" });

    await waitStatus(wf, "gs-1", "completed", 5000);
    await waitStatus(wf, "gs-2", "completed", 5000);

    expect(maxActive).toBe(1);

    await wf.stop();
  });

  // B keeps the slot through a durable sleep, leaving the only poller free.
  test("a sleeper woken while its partition is full waits for a slot", async () => {
    const redis = createRedis();
    const order: string[] = [];

    const wf = defineWorkflow<string, void>({
      name: `woken-full-${crypto.randomUUID()}`,
      redis,
      ...fast,
      concurrency: 1,
      partitionBy: () => "shared",
      handler: async ({ input, sleep: durableSleep, step }) => {
        if (input === "A") {
          await step("enter", async () => {
            order.push("enter:A");
          });
          await durableSleep(150, { releaseSlot: true });
          await step("after-sleep", async () => {
            order.push("after-sleep:A");
          });
          return;
        }

        await step("enter", async () => {
          order.push("enter:B");
        });
        await durableSleep(300);
        await step("exit", async () => {
          order.push("exit:B");
        });
      },
    });

    await wf.start("A", { executionId: "woken-A" });
    await waitFor(() => order.includes("enter:A"));
    await wf.start("B", { executionId: "woken-B" });

    await waitStatus(wf, "woken-A", "completed", 5000);
    await waitStatus(wf, "woken-B", "completed", 5000);

    expect(order).toEqual(["enter:A", "enter:B", "exit:B", "after-sleep:A"]);

    await wf.stop();
  });

  test("json roundtrip for input result and steps", async () => {
    const redis = createRedis();

    const wf = defineWorkflow<{ n: number }, { n: number }>({
      name: `json-${crypto.randomUUID()}`,
      redis,
      ...fast,
      handler: async ({ input, step }) => {
        const doubled = await step("d", async () => input.n * 2);
        return { n: doubled as number };
      },
    });

    const { executionId } = await wf.start({ n: 4 });
    const execution = await waitStatus(wf, executionId, "completed");

    expect(execution.input).toEqual({ n: 4 });
    expect(execution.result).toEqual({ n: 8 });

    await wf.stop();
  });

  test("onEvent receives every history event in order, including undo steps", async () => {
    const redis = createRedis();
    const name = `on-event-${crypto.randomUUID()}`;
    const seen: HistoryEvent[] = [];
    const inputs = new Set<number>();
    const startedAts = new Set<number>();
    const stepStartedAts: (number | undefined)[] = [];
    const stepTotals: Record<number, (number | undefined)[]> = {};
    const compensationStartedAts: (number | undefined)[] = [];
    const willRetries: (boolean | undefined)[] = [];
    const workflowNames = new Set<string>();

    const wf = defineWorkflow<{ id: number }, void>({
      name,
      redis,
      ...fast,
      retries: 1,
      hooks: {
        onEvent: (context) => {
          const { input, startedAt, stepStartedAt, event } = context;
          inputs.add(input.id);
          startedAts.add(startedAt);
          stepStartedAts.push(stepStartedAt);

          if (context.stepAttempt !== undefined) {
            stepTotals[seen.length] = [
              context.stepAttempt,
              context.stepFirstStartedAt,
            ];
          }

          compensationStartedAts.push(context.compensationStartedAt);
          willRetries.push(context.willRetry);
          workflowNames.add(context.workflowName);
          seen.push(event);
        },
      },
      handler: async ({ step, sleep: pause }) => {
        await step("create", async () => 1, { compensate: async () => {} });
        await pause(1);
        await step("charge", async () => {
          throw new Error("declined");
        });
      },
    });

    const { executionId } = await wf.start({ id: 7 });
    await waitStatus(wf, executionId, "failed");
    await wf.stop();

    const rows = await new WorkflowStore(redis, name).loadHistory(executionId);
    const history = rows.map((raw) => JSON.parse(raw));

    expect(seen).toEqual(history);
    expect(seen.map((event) => event.type)).toEqual([
      "WorkflowStarted",
      "StepStarted",
      "StepCompleted",
      "TimerStarted",
      "TimerFired",
      "StepStarted",
      "StepFailed",
      "StepStarted",
      "StepFailed",
      "CompensationStarted",
      "StepStarted",
      "StepCompleted",
      "WorkflowFailed",
    ]);
    expect([...inputs]).toEqual([7]);
    expect([...workflowNames]).toEqual([name]);

    // Only StepFailed carries willRetry; the second failure exhausts retries.
    const failedAttempts = willRetries.filter((value) => value !== undefined);

    expect(failedAttempts).toEqual([true, false]);
    expect([...startedAts]).toEqual([history[0].timestamp]);

    const at = (index: number) => history[index].timestamp;

    expect(stepStartedAts).toEqual([
      undefined,
      undefined,
      at(1),
      undefined,
      undefined,
      undefined,
      at(5),
      undefined,
      at(7),
      undefined,
      undefined,
      at(10),
      undefined,
    ]);

    // Keyed by history index: [attempt, first attempt start], undo included.
    expect(stepTotals).toEqual({
      2: [1, at(1)],
      6: [1, at(5)],
      8: [2, at(5)],
      11: [1, at(10)],
    });

    const beforeUndo = Array(9).fill(undefined);
    const duringUndo = Array(4).fill(at(9));

    expect(compensationStartedAts).toEqual([...beforeUndo, ...duringUndo]);
  });

  test("cancel mid-step still records completed step then cancels", async () => {
    const redis = createRedis();
    const cancelled: string[] = [];

    const wf = defineWorkflow({
      name: `cancel-complete-step-${crypto.randomUUID()}`,
      redis,
      ...fast,
      hooks: {
        onCancel: ({ executionId }) => {
          cancelled.push(executionId);
        },
      },
      handler: async ({ executionId, step }) => {
        await step("finish-anyway", async () => {
          await wf.cancel(executionId);
          return "saved";
        });

        await step("after", async () => "should-not-run");

        return "done";
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "cancelled");

    expect(execution.steps.map((s) => s.name)).toEqual(["finish-anyway"]);
    expect(execution.steps.some((s) => s.name === "after")).toBe(false);

    await wf.stop();

    expect(cancelled).toEqual([executionId]);
  });

  test("resume failed execution", async () => {
    const redis = createRedis();
    let attempts = 0;
    let starts = 0;

    const wf = defineWorkflow({
      name: `resume-${crypto.randomUUID()}`,
      redis,
      ...fast,
      retries: 0,
      hooks: {
        onStart: () => {
          starts++;
        },
      },
      handler: async ({ step }) => {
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
    expect(starts).toBe(1);

    await wf.stop();
  });

  test("resume clears sticky cancel after fail race", async () => {
    const redis = createRedis();
    let attempts = 0;
    const name = `resume-cancel-${crypto.randomUUID()}`;
    const metaKey = (id: string) => `workflow:${name}:meta:${id}`;

    const wf = defineWorkflow({
      name,
      redis,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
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

    // A cancel accepted just before the run committed its failure.
    await redis.hset(metaKey(executionId), "cancelRequestedAt", "1");

    await wf.resume(executionId);

    expect((await redis.hgetall(metaKey(executionId))).cancelRequestedAt).toBe(
      "",
    );

    const execution = await waitStatus(wf, executionId, "completed");

    expect(execution.result).toBe("ok");

    await wf.stop();
  });

  test("commit reports a cancel requested by another replica mid-step", async () => {
    const redis = createRedis();
    const name = `cancel-mid-step-${crypto.randomUUID()}`;
    const other = new WorkflowStore(redis, name);
    const ran: string[] = [];
    let abortedDuringStep: boolean | undefined;

    const wf = defineWorkflow({
      name,
      redis,
      ...fast,
      lockTTL: 60_000,
      handler: async ({ step, executionId }) => {
        await step("first", async ({ signal }) => {
          ran.push("first");
          // Another replica's cancel: meta flag only, no local abort here.
          await other.requestCancel(executionId);
          abortedDuringStep = signal.aborted;
          return 1;
        });

        await step("second", async () => {
          ran.push("second");
          return 2;
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "cancelled");

    expect(abortedDuringStep).toBe(false);
    expect(ran).toEqual(["first"]);
    expect(execution.steps.map((s) => s.name)).toEqual(["first"]);

    await wf.stop();
  });

  describe("api edges", () => {
    test("duplicate workflow name throws", async () => {
      const redis = createRedis();
      const name = `dup-${crypto.randomUUID()}`;

      const wf = defineWorkflow({
        name,
        redis,
        ...fast,
        handler: async () => {},
      });

      expect(() =>
        defineWorkflow({ name, redis, ...fast, handler: async () => {} }),
      ).toThrow(DuplicateWorkflowError);

      await wf.stop();
    });

    test("rejects invalid retention options", () => {
      const define = (options: {
        retentionTTL?: number;
        retentionMax?: number;
      }) =>
        defineWorkflow({
          name: `retain-bad-${crypto.randomUUID()}`,
          redis: createRedis(),
          ...options,
          handler: async () => "ok",
        });

      expect(() => define({ retentionTTL: -1 })).toThrow(
        "retentionTTL must be a non-negative number",
      );
      expect(() => define({ retentionMax: 0 })).toThrow(
        "retentionMax must be a positive integer",
      );
      expect(() => define({ retentionMax: 1.5 })).toThrow(
        "retentionMax must be a positive integer",
      );
    });

    test("cancel and resume throw NotFoundError for an unknown execution", async () => {
      const redis = createRedis();

      const wf = defineWorkflow({
        name: `missing-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async () => "ok",
      });

      await expect(wf.cancel("nonexistent")).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(wf.resume("nonexistent")).rejects.toBeInstanceOf(
        NotFoundError,
      );

      await wf.stop();
    });

    test("start partitionKey overrides partitionBy", async () => {
      const redis = createRedis();
      const name = `pov-${crypto.randomUUID()}`;

      const wf = defineWorkflow<{ envId: string }, string>({
        name,
        redis,
        ...fast,
        partitionBy: (input) => input.envId,
        handler: async () => "done",
      });

      await wf.start(
        { envId: "a" },
        { executionId: "pov-1", partitionKey: "shared" },
      );

      expect(
        await redis.hget(`workflow:${name}:meta:pov-1`, "partitionKey"),
      ).toBe("shared");

      await wf.stop();
    });

    test("rejects an empty partition key from partitionBy", async () => {
      const redis = createRedis();

      const wf = defineWorkflow<{ key: string }, string>({
        name: `empty-pk-${crypto.randomUUID()}`,
        redis,
        ...fast,
        partitionBy: (input) => input.key,
        handler: async () => "done",
      });

      await expect(wf.start({ key: "" })).rejects.toBeInstanceOf(
        WorkflowStoreError,
      );

      await wf.stop();
    });

    test("rejects duplicate execution ids", async () => {
      const redis = createRedis();

      const wf = defineWorkflow({
        name: `dupe-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async () => "ok",
      });

      await wf.start({}, { executionId: "exec-1" });

      await expect(
        wf.start({}, { executionId: "exec-1" }),
      ).rejects.toMatchObject({
        name: "WorkflowStoreError",
        message: "Workflow execution exec-1 already exists",
      });

      await wf.stop();
    });

    test("rejects empty or colon-containing execution ids", async () => {
      const redis = createRedis();

      const wf = defineWorkflow({
        name: `bad-id-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async () => "ok",
      });

      await expect(wf.start({}, { executionId: "" })).rejects.toMatchObject({
        name: "WorkflowStoreError",
        message: "Execution id must be a non-empty string",
      });

      await expect(wf.start({}, { executionId: "a:b" })).rejects.toMatchObject({
        name: "WorkflowStoreError",
        message: 'Execution id must not contain ":"',
      });

      await wf.stop();
    });

    test("rejects concurrent duplicate custom execution ids", async () => {
      const redis = createRedis();

      const wf = defineWorkflow({
        name: `race-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async () => "ok",
      });

      const results = await Promise.allSettled([
        wf.start({}, { executionId: "exec-race" }),
        wf.start({}, { executionId: "exec-race" }),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const failure = rejected[0];

      if (!failure || failure.status !== "rejected") {
        throw new Error("expected one start to reject");
      }

      expect(failure.reason).toBeInstanceOf(WorkflowStoreError);

      await wf.stop();
    });

    test("cancel is a no-op when the run turns terminal or compensating first", async () => {
      for (const status of ["completed", "compensating"] as const) {
        const redis = createRedis();
        const name = `cancel-race-${status}-${crypto.randomUUID()}`;
        const metaKey = (id: string) => `workflow:${name}:meta:${id}`;
        let cancels = 0;

        const wf = defineWorkflow({
          name,
          redis,
          ...fast,
          hooks: {
            onCancel: () => {
              cancels++;
            },
          },
          handler: async ({ sleep: durableSleep }) => {
            await durableSleep(60_000);
          },
        });

        const { executionId } = await wf.start({});
        await waitStatus(wf, executionId, "running");

        // The run finishes (or starts unwinding) on another replica right
        // before the cancel script executes.
        const send = redis.send.bind(redis);
        redis.send = async (command: string, args: string[]) => {
          if (command === "EVAL" && args[0] === CANCEL_EXECUTION) {
            await redis.hset(metaKey(executionId), "status", status);
          }

          return send(command, args);
        };

        const result = await wf.cancel(executionId);

        expect(result.status).toBe(status);
        expect(
          (await redis.hgetall(metaKey(executionId))).cancelRequestedAt,
        ).toBe("");
        // Still due at the sleep's fireAt, not pulled forward.
        expect(
          await redis.zrangebyscore(`workflow:${name}:due`, 0, Date.now()),
        ).not.toContain(executionId);

        await sleep(50);

        expect((await wf.get(executionId)).status).toBe(status);
        expect(cancels).toBe(0);

        await wf.stop();
      }
    });

    test("resume rejects non-failed executions", async () => {
      const redis = createRedis();

      const wf = defineWorkflow({
        name: `resume-rules-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async () => "done",
      });

      const { executionId } = await wf.start({});
      await waitStatus(wf, executionId, "completed");

      await expect(wf.resume(executionId)).rejects.toMatchObject({
        name: "WorkflowStoreError",
        message: expect.stringContaining(
          "only failed executions can be resumed",
        ),
      });

      await wf.stop();
    });

    test("resume racing a completion leaves the terminal status alone", async () => {
      const redis = createRedis();
      const name = `resume-race-${crypto.randomUUID()}`;
      const store = new WorkflowStore(redis, name);

      const wf = defineWorkflow({
        name,
        redis,
        ...fast,
        retries: 0,
        handler: async ({ step }) => {
          await step("once", async () => {
            throw new Error("boom");
          });
        },
      });

      const { executionId } = await wf.start({});
      await waitStatus(wf, executionId, "failed");
      await wf.stop();

      const live = defineWorkflow({
        name,
        redis,
        ...fast,
        retries: 0,
        handler: async ({ step }) => {
          await step("once", async () => "ok");
        },
      });

      // Another replica completes the execution right before the resume
      // script runs.
      const send = redis.send.bind(redis);
      redis.send = async (command: string, args: string[]) => {
        if (command === "EVAL" && args[0] === RESUME_EXECUTION) {
          await redis.hset(
            `workflow:${name}:meta:${executionId}`,
            "status",
            "completed",
            "completedAt",
            String(Date.now()),
            "result",
            '"done"',
            "error",
            "",
            "failedAt",
            "",
          );
        }

        return send(command, args);
      };

      await expect(live.resume(executionId)).rejects.toMatchObject({
        name: "WorkflowStoreError",
        message: expect.stringContaining(
          "is completed, only failed executions can be resumed",
        ),
      });

      expect((await live.get(executionId)).status).toBe("completed");
      expect(
        await redis.zrangebyscore(`workflow:${name}:due`, 0, "+inf"),
      ).not.toContain(executionId);

      const history = await store.loadHistory(executionId);
      const resumed = history.some((raw) => {
        const event = JSON.parse(raw) as { type?: string };
        return event.type === "WorkflowResumed";
      });

      expect(resumed).toBe(false);

      await live.stop();
    });

    test("concurrent resumes apply exactly once", async () => {
      const redis = createRedis();
      const name = `resume-concurrent-${crypto.randomUUID()}`;
      const wf = failOnce(name, redis);
      const { executionId } = await wf.start({});

      await waitStatus(wf, executionId, "failed");

      const results = await Promise.allSettled([
        wf.resume(executionId),
        wf.resume(executionId),
        wf.resume(executionId),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(2);

      for (const result of rejected) {
        expect(result.reason).toMatchObject({
          name: "WorkflowStoreError",
          message: expect.stringContaining(
            "only failed executions can be resumed",
          ),
        });
      }

      const execution = await waitStatus(wf, executionId, "completed");
      expect(execution.result).toBe("ok");

      const history = await new WorkflowStore(redis, name).loadHistory(
        executionId,
      );
      const resumes = history.filter((raw) => {
        const event = JSON.parse(raw) as { type?: string };
        return event.type === "WorkflowResumed";
      });

      expect(resumes).toHaveLength(1);

      await wf.stop();
    });
  });

  describe("hooks and retries", () => {
    test("retries step after transient failure then succeeds", async () => {
      const redis = createRedis();
      let stepAttempts = 0;

      const wf = defineWorkflow({
        name: `retry-ok-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 2,
        handler: async ({ step }) => {
          await step("flaky", async () => {
            stepAttempts++;

            if (stepAttempts < 3) {
              throw new Error("transient");
            }

            return "ok";
          });

          return "done";
        },
      });

      const { executionId } = await wf.start({});
      const execution = await waitStatus(wf, executionId, "completed");

      expect(execution.result).toBe("done");
      expect(stepAttempts).toBe(3);

      await wf.stop();
    });

    test("calls onError when retries are exhausted", async () => {
      const redis = createRedis();
      const errorContexts: Array<{
        stepName: string;
        totalAttempts: number;
        errorHistoryLength: number;
      }> = [];

      const wf = defineWorkflow({
        name: `on-error-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 1,
        hooks: {
          onError: (context) => {
            errorContexts.push({
              stepName: context.stepName,
              totalAttempts: context.totalAttempts,
              errorHistoryLength: context.errorHistory.length,
            });
          },
        },
        handler: async ({ step }) => {
          await step("flaky", async () => {
            throw new Error("permanent fail");
          });
        },
      });

      const { executionId } = await wf.start({});
      await waitStatus(wf, executionId, "failed");

      expect(errorContexts.length).toBe(1);
      expect(errorContexts[0]?.stepName).toBe("flaky");
      expect(errorContexts[0]?.totalAttempts).toBe(2);
      expect(errorContexts[0]?.errorHistoryLength).toBe(2);

      await wf.stop();
    });

    test("fail() calls onError and skips onRetry", async () => {
      const redis = createRedis();
      let onRetryCalls = 0;
      const errorContexts: Array<{
        stepName: string;
        error: Error;
        totalAttempts: number;
      }> = [];

      class PermanentError extends Error {}

      const wf = defineWorkflow({
        name: `fail-hooks-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 3,
        hooks: {
          onRetry: () => {
            onRetryCalls++;
          },
          onError: (context) => {
            errorContexts.push({
              stepName: context.stepName,
              error: context.error,
              totalAttempts: context.totalAttempts,
            });
          },
        },
        handler: async ({ step }) => {
          await step("risky", async ({ fail }) => {
            fail(new PermanentError("permanent"));
          });
        },
      });

      const { executionId } = await wf.start({});
      const execution = await waitStatus(wf, executionId, "failed");

      expect(execution.error).toBe("permanent");
      expect(onRetryCalls).toBe(0);
      expect(errorContexts.length).toBe(1);
      expect(errorContexts[0]?.stepName).toBe("risky");
      expect(errorContexts[0]?.error).toBeInstanceOf(PermanentError);
      expect(errorContexts[0]?.error.message).toBe("permanent");
      expect(errorContexts[0]?.totalAttempts).toBe(1);

      await wf.stop();
    });

    test("onFail fires once with the registered error class after status is failed", async () => {
      const redis = createRedis();
      const failures: Error[] = [];
      const statuses: string[] = [];

      const wf = defineWorkflow({
        name: `on-fail-${crypto.randomUUID()}`,
        redis,
        ...fast,
        errors: [CardDeclinedError],
        hooks: {
          onFail: async ({ executionId, error }) => {
            failures.push(error);
            statuses.push((await wf.get(executionId)).status);
          },
        },
        handler: async ({ step }) => {
          await step("charge", async ({ fail }) => {
            fail(new CardDeclinedError("card declined"));
          });
        },
      });

      const { executionId } = await wf.start({});
      await waitStatus(wf, executionId, "failed");
      await waitFor(() => failures.length > 0);

      expect(failures.length).toBe(1);
      expect(failures[0]).toBeInstanceOf(CardDeclinedError);
      expect(failures[0]?.message).toBe("card declined");
      expect(statuses).toEqual(["failed"]);

      await wf.stop();
    });

    test("onError errorHistory after resume starts a new attempt series", async () => {
      const redis = createRedis();
      let attempts = 0;
      let lastHistory: { attempt: number; error: string }[] = [];

      const wf = defineWorkflow({
        name: `resume-error-history-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 0,
        hooks: {
          onError: ({ errorHistory }) => {
            lastHistory = errorHistory.map(({ attempt, error }) => ({
              attempt,
              error,
            }));
          },
        },
        handler: async ({ step }) => {
          await step("once", async () => {
            attempts++;
            throw new Error(attempts === 1 ? "first" : "second");
          });
        },
      });

      const { executionId } = await wf.start({});
      await waitStatus(wf, executionId, "failed");
      expect(lastHistory).toEqual([{ attempt: 1, error: "first" }]);

      await wf.resume(executionId);
      await waitStatus(wf, executionId, "failed");

      expect(lastHistory).toEqual([{ attempt: 1, error: "second" }]);

      await wf.stop();
    });

    test("hook errors do not fail the workflow", async () => {
      const redis = createRedis();

      const wf = defineWorkflow({
        name: `hook-throw-${crypto.randomUUID()}`,
        redis,
        ...fast,
        hooks: {
          onStart: () => {
            throw new Error("hook boom");
          },
          onComplete: () => {
            throw new Error("complete boom");
          },
        },
        handler: async () => "done",
      });

      const { executionId } = await wf.start({});
      const execution = await waitStatus(wf, executionId, "completed");

      expect(execution.result).toBe("done");

      await wf.stop();
    });
  });

  describe("falsy step outputs", () => {
    const cases = [
      ["null", null],
      ["zero", 0],
    ] as const;

    for (const [label, value] of cases) {
      test(`caches ${label} step output and does not re-run on resume`, async () => {
        const redis = createRedis();
        let stepRuns = 0;
        let shouldFailWorkflow = true;

        const wf = defineWorkflow<{ id: number }, unknown>({
          name: `falsy-${label}-${crypto.randomUUID()}`,
          redis,
          ...fast,
          retries: 0,
          handler: async ({ step }) => {
            const result = await step("produce", async () => {
              stepRuns++;
              return value;
            });

            if (shouldFailWorkflow) {
              shouldFailWorkflow = false;
              throw new Error("fail after step");
            }

            return result;
          },
        });

        const { executionId } = await wf.start({ id: 1 });
        await waitStatus(wf, executionId, "failed");

        expect(stepRuns).toBe(1);

        await wf.resume(executionId);
        const execution = await waitStatus(wf, executionId, "completed");

        expect(execution.result).toStrictEqual(value ?? null);
        expect(stepRuns).toBe(1);

        await wf.stop();
      });
    }
  });

  describe("serialization", () => {
    const seedExecution = async (
      store: WorkflowStore,
      name: string,
      input: string,
    ) => {
      const now = String(Date.now());

      await store.createExecution("e1", {
        name,
        status: "pending",
        input,
        result: "",
        error: "",
        createdAt: now,
        updatedAt: now,
        completedAt: "",
        failedAt: "",
        cancelledAt: "",
        partitionKey: "",
        cancelRequestedAt: "",
      });
    };

    test("fails without retrying when a step returns a circular value", async () => {
      const redis = createRedis();
      let calls = 0;

      const wf = defineWorkflow({
        name: `ser-step-err-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 3,
        handler: async ({ step }) => {
          await step("circular", async () => {
            calls++;
            const value: { self?: unknown } = {};
            value.self = value;
            return value;
          });

          return "done";
        },
      });

      const { executionId } = await wf.start({});
      const execution = await waitStatus(wf, executionId, "failed");

      expect(execution.error).toMatch(/serializ/i);
      expect(execution.errorName).toBe("NonRetryableStepError");
      expect(calls).toBe(1);

      await wf.stop();
    });

    for (const [part, message] of [
      ["input", "Unable to deserialize input"],
      ["history", "Unable to deserialize history event"],
    ] as const) {
      test(`fails instead of retrying when the stored ${part} is unreadable`, async () => {
        const redis = createRedis();
        const name = `unreadable-${part}-${crypto.randomUUID()}`;
        const store = new WorkflowStore(redis, name);
        let input = "{}";
        let failHooks = 0;

        if (part === "input") input = "not-json{{{";

        await seedExecution(store, name, input);

        if (part === "history") {
          await redis.rpush(`workflow:${name}:history:e1`, "not-json{{{");
        }

        const history = await store.loadHistory("e1");

        const wf = defineWorkflow({
          name,
          redis,
          ...fast,
          handler: async () => "done",
          hooks: {
            onFail: () => {
              failHooks++;
            },
          },
        });

        await waitFor(async () => {
          const meta = await store.getMeta("e1");
          return meta?.status === "failed";
        });
        await wf.stop();

        const meta = await store.getMeta("e1");
        const failed = await listWorkflows(redis, { name, status: "failed" });

        expect(meta?.error).toBe(message);
        expect(meta?.errorName).toBe("SerializationError");
        expect(await store.loadHistory("e1")).toEqual(history);
        expect(await redis.zscore(`workflow:${name}:due`, "e1")).toBeNull();
        expect(
          await redis.zscore(`workflow:${name}:capacity:*`, "e1"),
        ).toBeNull();
        expect(failed.map((item) => item.id)).toEqual(["e1"]);
        expect(failHooks).toBe(0);
      });
    }

    test("unreadable compensating execution keeps its forward failure", async () => {
      const redis = createRedis();
      const name = `unreadable-comp-${crypto.randomUUID()}`;
      const store = new WorkflowStore(redis, name);
      const now = String(Date.now());

      await store.createExecution("e1", {
        name,
        status: "compensating",
        input: "{}",
        result: "",
        error: "undo exploded",
        errorName: "UndoError",
        originalError: "forward boom",
        originalErrorName: "ForwardError",
        createdAt: now,
        updatedAt: now,
        completedAt: "",
        failedAt: "",
        cancelledAt: "",
        partitionKey: "",
        cancelRequestedAt: "",
        unwoundAt: now,
      });
      await redis.rpush(`workflow:${name}:history:e1`, "not-json{{{");

      const wf = defineWorkflow({
        name,
        redis,
        ...fast,
        handler: async () => "done",
      });

      await waitFor(async () => {
        const meta = await store.getMeta("e1");
        return meta?.status === "failed";
      });

      const meta = await store.getMeta("e1");

      expect(meta?.originalError).toBe("forward boom");
      expect(meta?.originalErrorName).toBe("ForwardError");
      expect(meta?.compensationError).toBeUndefined();
      expect(meta?.error).toBe("Unable to deserialize history event");

      await wf.stop();
    });

    test("fails and compensates when the workflow result cannot be serialized", async () => {
      const redis = createRedis();
      let undone = 0;

      const wf = defineWorkflow({
        name: `ser-result-err-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async ({ step }) => {
          await step("made", async () => "made", {
            compensate: async () => {
              undone++;
            },
          });

          return 10n;
        },
      });

      const { executionId } = await wf.start({});
      const execution = await waitStatus(wf, executionId, "failed");

      expect(execution.error).toBe("Unable to serialize result");
      expect(undone).toBe(1);

      await wf.stop();
    });
  });

  describe("determinism", () => {
    for (const ms of [-1]) {
      test(`sleep(${ms}) fails the run without recording a timer`, async () => {
        const redis = createRedis();
        const name = `bad-sleep-${crypto.randomUUID()}`;

        const wf = defineWorkflow({
          name,
          redis,
          ...fast,
          handler: async ({ sleep: durableSleep }) => {
            await durableSleep(ms);
            return "slept";
          },
        });

        const { executionId } = await wf.start({});
        const execution = await waitStatus(wf, executionId, "failed");

        expect(execution.error).toBe(
          "sleep(ms) requires a non-negative finite number",
        );
        expect(await eventTypes(redis, name, executionId)).not.toContain(
          "TimerStarted",
        );

        await wf.stop();
      });
    }

    test("nondeterminism fails when step name mismatches history", async () => {
      const redis = createRedis();
      let useAltName = false;

      const wf = defineWorkflow({
        name: `nondet-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 0,
        handler: async ({ step }) => {
          await step(useAltName ? "beta" : "alpha", async () => "cached");

          if (!useAltName) {
            useAltName = true;
            throw new Error("fail after step");
          }

          return "done";
        },
      });

      const { executionId } = await wf.start({});
      await waitStatus(wf, executionId, "failed");

      await wf.resume(executionId);
      const execution = await waitStatus(wf, executionId, "failed");

      expect(execution.error).toContain("nondeterminism");

      await wf.stop();
    });

    test("handler that swallows errors still runs its steps and sleeps", async () => {
      const redis = createRedis();
      const calls: string[] = [];

      const wf = defineWorkflow({
        name: `swallow-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async ({ step, sleep: durableSleep }) => {
          try {
            await step("charge", async () => {
              calls.push("charge");
            });
            await durableSleep(10);
          } catch {}

          try {
            await step("notify", async () => {
              calls.push("notify");
            });
          } catch (error) {
            throw new Error(`wrapped: ${(error as Error).message}`);
          }

          return "done";
        },
      });

      const { executionId } = await wf.start({});
      const execution = await waitStatus(wf, executionId, "completed");

      expect(execution.result).toBe("done");
      expect(execution.steps.map((s) => s.name)).toEqual(["charge", "notify"]);
      expect(calls).toEqual(["charge", "notify"]);

      await wf.stop();
    });

    test("nondeterminism fails when step removed from history", async () => {
      const redis = createRedis();
      let dropSecond = false;

      const wf = defineWorkflow({
        name: `nondet-rm-step-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 0,
        handler: async ({ step }) => {
          await step("a", async () => "1");

          if (!dropSecond) {
            await step("b", async () => "2");
            dropSecond = true;
            throw new Error("fail after steps");
          }

          return "done";
        },
      });

      const { executionId } = await wf.start({});
      await waitStatus(wf, executionId, "failed");

      await wf.resume(executionId);
      const execution = await waitStatus(wf, executionId, "failed");

      expect(execution.error).toContain("nondeterminism: historical step");

      await wf.stop();
    });

    test("nondeterminism fails when timer removed from history", async () => {
      const redis = createRedis();
      let dropSleep = false;

      const wf = defineWorkflow({
        name: `nondet-rm-timer-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 0,
        handler: async ({ step, sleep: durableSleep }) => {
          await step("a", async () => "1");

          if (!dropSleep) {
            await durableSleep(5);
            dropSleep = true;
            throw new Error("fail after sleep");
          }

          return "done";
        },
      });

      const { executionId } = await wf.start({});
      await waitStatus(wf, executionId, "failed");

      await wf.resume(executionId);
      const execution = await waitStatus(wf, executionId, "failed");

      expect(execution.error).toContain("nondeterminism: historical timer");

      await wf.stop();
    });

    test("nondeterminism fails when sleep delay changes", async () => {
      const redis = createRedis();
      let longer = false;

      const wf = defineWorkflow({
        name: `nondet-delay-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 0,
        handler: async ({ sleep: durableSleep }) => {
          await durableSleep(longer ? 100 : 5);

          if (!longer) {
            longer = true;
            throw new Error("fail after sleep");
          }

          return "done";
        },
      });

      const { executionId } = await wf.start({});
      await waitStatus(wf, executionId, "failed");

      await wf.resume(executionId);
      const execution = await waitStatus(wf, executionId, "failed");

      expect(execution.error).toContain("expected delay 5, got 100");

      await wf.stop();
    });
  });

  describe("listWorkflows", () => {
    test("filters by name and status", async () => {
      const redis = createRedis();
      const now = String(Date.now());

      await redis.hset(
        "workflow:filter-onboard:meta:filter-onboard-1",
        "name",
        "filter-onboard",
        "status",
        "completed",
        "createdAt",
        now,
        "updatedAt",
        now,
        "completedAt",
        now,
        "failedAt",
        "",
        "cancelledAt",
        "",
      );

      await redis.hset(
        "workflow:filter-provision:meta:filter-provision-1",
        "name",
        "filter-provision",
        "status",
        "failed",
        "createdAt",
        now,
        "updatedAt",
        now,
        "completedAt",
        "",
        "failedAt",
        now,
        "cancelledAt",
        "",
      );

      const byName = await listWorkflows(redis, { name: "filter-onboard" });
      const byStatus = await listWorkflows(redis, { status: "failed" });

      expect(byName.map((item) => item.id)).toEqual(["filter-onboard-1"]);
      expect(byStatus.map((item) => item.id)).toEqual(["filter-provision-1"]);
    });

    test("skips incomplete meta rows", async () => {
      const redis = createRedis();
      const now = String(Date.now());

      await redis.hset(
        "workflow:skip-ok:meta:skip-ok-1",
        "name",
        "skip-ok",
        "status",
        "completed",
        "createdAt",
        now,
        "updatedAt",
        now,
        "completedAt",
        now,
        "failedAt",
        "",
        "cancelledAt",
        "",
      );

      await redis.hset(
        "workflow:skip-noname:meta:skip-noname-1",
        "status",
        "completed",
        "createdAt",
        now,
        "updatedAt",
        now,
      );

      await redis.hset(
        "workflow:skip-nostatus:meta:skip-nostatus-1",
        "name",
        "skip-nostatus",
        "createdAt",
        now,
        "updatedAt",
        now,
      );

      await redis.hset(
        "workflow:skip-nots:meta:skip-nots-1",
        "name",
        "skip-nots",
        "status",
        "completed",
      );

      const listed = await listWorkflows(redis);

      expect(listed.map((item) => item.id)).toEqual(["skip-ok-1"]);
    });

    test("listWorkflows keeps id when workflow name contains :meta:", async () => {
      const redis = createRedis();
      const now = String(Date.now());
      const name = "has:meta:in-name";

      await redis.hset(
        `workflow:${name}:meta:exec-1`,
        "name",
        name,
        "status",
        "running",
        "createdAt",
        now,
        "updatedAt",
        now,
        "completedAt",
        "",
        "failedAt",
        "",
        "cancelledAt",
        "",
      );

      const listed = await listWorkflows(redis, { name });

      expect(listed.map((item) => item.id)).toEqual(["exec-1"]);
    });
  });

  describe("getWorkflow and cancelWorkflow", () => {
    test("cancelWorkflow records the request without a running worker", async () => {
      const redis = createRedis();
      const name = `cancel-helper-idle-${crypto.randomUUID()}`;

      const wf = defineWorkflow({
        name,
        redis,
        ...fast,
        handler: async () => {},
      });

      await wf.stop();

      const { executionId } = await wf.start(undefined);
      const requested = await cancelWorkflow(redis, { name, executionId });
      const cancelRequestedAt = await redis.hget(
        `workflow:${name}:meta:${executionId}`,
        "cancelRequestedAt",
      );

      expect(requested.executionId).toBe(executionId);
      expect(requested.status).toBe("pending");
      expect(requested.cancelledAt).toBeNull();
      expect(cancelRequestedAt).not.toBe("");
      expect(cancelRequestedAt).not.toBeNull();
    });
  });

  describe("retention", () => {
    test("retentionTTL 0 unlinks terminal keys", async () => {
      const redis = createRedis();
      const name = `retain-0-${crypto.randomUUID()}`;

      const wf = defineWorkflow({
        name,
        redis,
        ...fast,
        retentionTTL: 0,
        handler: async () => "ok",
      });

      const { executionId } = await wf.start({});

      await waitFor(async () => {
        const [error] = await mightThrow(wf.get(executionId));

        return error instanceof NotFoundError;
      });

      expect(await redis.pttl(`workflow:${name}:meta:${executionId}`)).toBe(-2);
      expect(await redis.pttl(`workflow:${name}:history:${executionId}`)).toBe(
        -2,
      );
      expect(await redis.pttl(`workflow:${name}:lease:${executionId}`)).toBe(
        -2,
      );

      await wf.stop();
    });

    test("a resume landing mid-trim keeps the resumed execution", async () => {
      const redis = createRedis();
      const name = `retain-race-${crypto.randomUUID()}`;
      let attempts = 0;

      const wf = defineWorkflow({
        name,
        redis,
        ...fast,
        retries: 0,
        retentionTTL: 60_000,
        retentionMax: 1,
        handler: async ({ step }) => {
          return step("once", async () => {
            attempts++;

            if (attempts === 1) throw new Error("boom");

            return "ok";
          });
        },
      });

      const { executionId } = await wf.start({});

      await waitStatus(wf, executionId, "failed");

      // The resume lands after trim picked the execution and before the
      // script that unlinks it.
      const send = redis.send.bind(redis);
      let resumed = false;

      redis.send = async (command: string, args: string[]) => {
        if (!resumed && command === "EVAL" && args[0] === TRIM_IF_MEMBER) {
          resumed = true;
          await wf.resume(executionId);
        }

        return send(command, args);
      };

      await new WorkflowStore(redis, name).trimTerminal(0);

      expect(resumed).toBe(true);

      const execution = await waitStatus(wf, executionId, "completed");

      expect(execution.result).toBe("ok");

      await wf.stop();
    });

    test("retentionMax unlinks oldest terminal executions", async () => {
      const redis = createRedis();
      const name = `retain-max-${crypto.randomUUID()}`;

      const wf = defineWorkflow({
        name,
        redis,
        ...fast,
        retentionTTL: 60_000,
        retentionMax: 2,
        handler: async () => "ok",
      });

      await wf.start({}, { executionId: "t1" });
      await waitStatus(wf, "t1", "completed");
      await sleep(5);
      await wf.start({}, { executionId: "t2" });
      await waitStatus(wf, "t2", "completed");
      await sleep(5);
      await wf.start({}, { executionId: "t3" });
      await waitStatus(wf, "t3", "completed");

      expect(await redis.pttl(`workflow:${name}:meta:t1`)).toBe(-2);
      expect(await redis.pttl(`workflow:${name}:meta:t2`)).toBeGreaterThan(0);
      expect(await redis.pttl(`workflow:${name}:meta:t3`)).toBeGreaterThan(0);

      await wf.stop();
    });
  });

  describe("compensate", () => {
    test("later step fail runs earlier compensations LIFO", async () => {
      const redis = createRedis();
      const order: string[] = [];

      const wf = defineWorkflow({
        name: `saga-lifo-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 0,
        handler: async ({ step }) => {
          await step(
            "create-vm",
            async () => {
              order.push("create-vm");
              return { id: "vm-1" };
            },
            {
              compensate: async ({ result }) => {
                order.push(`terminate:${result?.id}`);
              },
            },
          );

          await step(
            "attach-volume",
            async () => {
              order.push("attach-volume");
              return { id: "vol-1" };
            },
            {
              compensate: async ({ result }) => {
                order.push(`detach:${result?.id}`);
              },
            },
          );

          await step("provision", async () => {
            order.push("provision");
            throw new Error("provision failed");
          });
        },
      });

      const { executionId } = await wf.start({});
      const execution = await waitStatus(wf, executionId, "failed");

      expect(execution.error).toBe("provision failed");
      expect(order).toEqual([
        "create-vm",
        "attach-volume",
        "provision",
        "detach:vol-1",
        "terminate:vm-1",
      ]);

      await wf.stop();
    });

    test("crash mid-compensation resumes without re-running completed compensations", async () => {
      const redis = createRedis();
      const order: string[] = [];
      const name = `saga-crash-${crypto.randomUUID()}`;
      let hangDetach = true;
      let crashHang = true;

      const make = () =>
        defineWorkflow({
          name,
          redis,
          ...fast,
          retries: 0,
          lockTTL: 60,
          handler: async ({ step }) => {
            await step(
              "create-vm",
              async () => {
                order.push("create-vm");
                return { id: "vm-1" };
              },
              {
                compensate: async ({ result }) => {
                  order.push(`terminate:${result?.id}`);
                },
              },
            );

            await step(
              "attach-volume",
              async () => {
                order.push("attach-volume");
                return { id: "vol-1" };
              },
              {
                compensate: async ({ result }) => {
                  order.push(`detach:${result?.id}`);

                  if (hangDetach) {
                    hangDetach = false;

                    while (crashHang) {
                      await sleep(10);
                    }

                    throw new Error("crashed");
                  }
                },
              },
            );

            await step("provision", async () => {
              order.push("provision");
              throw new Error("provision failed");
            });
          },
        });

      const wf1 = make();
      const { executionId } = await wf1.start({});

      await waitFor(() => order.includes("detach:vol-1"));

      await expireLeases(redis);
      crashHang = false;
      await wf1.stop();

      const wf2 = make();
      const execution = await waitStatus(wf2, executionId, "failed");

      expect(execution.error).toBe("provision failed");
      expect(order.filter((item) => item.startsWith("detach:")).length).toBe(2);
      expect(order.filter((item) => item.startsWith("terminate:")).length).toBe(
        1,
      );

      await wf2.stop();
    });

    test("compensation retries exhaust then fail with compensation error", async () => {
      const redis = createRedis();
      let compensateAttempts = 0;

      const wf = defineWorkflow({
        name: `saga-retry-fail-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 1,
        handler: async ({ step }) => {
          await step("create-vm", async () => ({ id: "vm-1" }), {
            compensate: async () => {
              compensateAttempts++;
              throw new Error("terminate down");
            },
          });

          await step("provision", async () => {
            throw new Error("provision failed");
          });
        },
      });

      const { executionId } = await wf.start({});
      const execution = await waitStatus(wf, executionId, "failed");

      expect(execution.error).toBe("provision failed");
      expect(execution.compensationError).toBe("terminate down");
      expect(compensateAttempts).toBe(2);

      await wf.stop();
    });

    test("cancel after completed steps compensates then cancelled", async () => {
      const redis = createRedis();
      const order: string[] = [];
      let compensateSignalAborted: boolean | undefined;

      const wf = defineWorkflow({
        name: `saga-cancel-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 0,
        handler: async ({ step, sleep: durableSleep }) => {
          await step(
            "create-vm",
            async () => {
              order.push("create-vm");
              return { id: "vm-1" };
            },
            {
              compensate: async ({ result, signal }) => {
                compensateSignalAborted = signal.aborted;
                order.push(`terminate:${result?.id}`);
              },
            },
          );

          await durableSleep(10_000);
        },
      });

      const { executionId } = await wf.start({});

      await waitFor(async () => {
        const execution = await wf.get(executionId);
        return execution.steps.some((step) => step.name === "create-vm");
      });

      await wf.cancel(executionId);
      await waitStatus(wf, executionId, "cancelled");

      expect(order).toEqual(["create-vm", "terminate:vm-1"]);
      expect(compensateSignalAborted).toBe(false);

      await wf.stop();
    });

    test("handler throw after completed step still compensates", async () => {
      const redis = createRedis();
      const order: string[] = [];

      const wf = defineWorkflow({
        name: `saga-throw-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 0,
        handler: async ({ step }) => {
          await step(
            "create-vm",
            async () => {
              order.push("create-vm");
              return { id: "vm-1" };
            },
            {
              compensate: async ({ result }) => {
                order.push(`terminate:${result?.id}`);
              },
            },
          );

          throw new Error("oops");
        },
      });

      const { executionId } = await wf.start({});
      const execution = await waitStatus(wf, executionId, "failed");

      expect(execution.error).toBe("oops");
      expect(order).toEqual(["create-vm", "terminate:vm-1"]);

      await wf.stop();
    });

    test("a cancel reported by the sleep's wait commit keeps the visibility timeout during the unwind", async () => {
      const redis = createRedis();
      const name = `saga-sleep-cancel-race-${crypto.randomUUID()}`;
      const other = new WorkflowStore(redis, name);
      const lockTTL = 60_000;
      const sleepMs = 60 * 60_000;
      let cancelled = false;
      let dueDuringUndo: { score: number | null; limit: number } | undefined;

      // The cancel lands right before the commit of due = fireAt, so that
      // commit overwrites the cancel's own due score and reports the cancel.
      // lockTTL is long, so no heartbeat runs while the test is going.
      beforeCommit(async ({ executionId, dueAt }) => {
        if (cancelled || dueAt === undefined) return;
        if (dueAt <= Date.now() + lockTTL) return;

        cancelled = true;
        await other.requestCancel(executionId);
      });

      const wf = defineWorkflow({
        name,
        redis,
        ...fast,
        lockTTL,
        handler: async ({ step, sleep: durableSleep, executionId }) => {
          await step("create-vm", async () => ({ id: "vm-1" }), {
            compensate: async () => {
              const score = await redis.zscore(
                `workflow:${name}:due`,
                executionId,
              );

              dueDuringUndo = {
                score,
                limit: Date.now() + lockTTL,
              };
            },
          });

          await durableSleep(sleepMs);
        },
      });

      const { executionId } = await wf.start({});
      const execution = await waitStatus(wf, executionId, "cancelled");

      expect(cancelled).toBe(true);
      expect(execution.cancelledAt).not.toBeNull();
      expect(dueDuringUndo).toBeDefined();
      expect(dueDuringUndo?.score).not.toBeNull();
      expect(dueDuringUndo?.score).toBeLessThanOrEqual(
        dueDuringUndo?.limit ?? 0,
      );

      await wf.stop();
    });

    test("cancel-initiated compensate exhaust ends failed without onCancel", async () => {
      const redis = createRedis();
      let onCancelCalls = 0;
      let compensateAttempts = 0;

      const wf = defineWorkflow({
        name: `saga-cancel-exhaust-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 1,
        hooks: {
          onCancel: () => {
            onCancelCalls++;
          },
        },
        handler: async ({ step, sleep: durableSleep }) => {
          await step("create-vm", async () => ({ id: "vm-1" }), {
            compensate: async () => {
              compensateAttempts++;
              throw new Error("terminate down");
            },
          });

          await durableSleep(10_000);
        },
      });

      const { executionId } = await wf.start({});

      await waitFor(async () => {
        const execution = await wf.get(executionId);
        return execution.steps.some((step) => step.name === "create-vm");
      });

      await wf.cancel(executionId);
      const execution = await waitStatus(wf, executionId, "failed");

      expect(execution.error).toBe("terminate down");
      expect(execution.compensationError).toBe("terminate down");
      expect(compensateAttempts).toBe(2);
      expect(onCancelCalls).toBe(0);

      await wf.stop();
    });
  });

  describe("startSync", () => {
    test("waits for completed result", async () => {
      const redis = createRedis();

      const wf = defineWorkflow<{ value: number }, { doubled: number }>({
        name: `sync-ok-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async ({ input, step }) => {
          const doubled = await step("double", async () => input.value * 2);
          return { doubled };
        },
      });

      const result = await awaitStartSync(wf.startSync({ value: 21 }));

      expect(result.status).toBe("completed");
      expect(result.result).toEqual({ doubled: 42 });
      expect(result.error).toBeNull();

      await wf.stop();
    });

    test("timeout returns timeout and cancelOnTimeout requests cancel", async () => {
      const redis = createRedis();

      const wf = defineWorkflow({
        name: `sync-timeout-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async ({ sleep }) => {
          await sleep(60_000);
        },
      });

      const result = await awaitStartSync(
        wf.startSync(
          {},
          { executionId: "slow-1", timeoutMs: 20, cancelOnTimeout: true },
        ),
      );

      expect(result.status).toBe("timeout");
      expect(result.result).toBeNull();
      expect(result.error).toBeNull();

      await waitStatus(wf, "slow-1", "cancelled");

      await wf.stop();
    });

    test("rejects invalid timeoutMs", async () => {
      const redis = createRedis();
      const name = `sync-timeout-bad-${crypto.randomUUID()}`;

      const wf = defineWorkflow({
        name,
        redis,
        ...fast,
        handler: async () => "ok",
      });

      await expect(
        wf.startSync({}, { timeoutMs: Number.NaN }),
      ).rejects.toBeInstanceOf(WorkflowStoreError);
      await expect(wf.startSync({}, { timeoutMs: -1 })).rejects.toBeInstanceOf(
        WorkflowStoreError,
      );

      expect(await listWorkflows(redis, { name })).toEqual([]);

      await wf.stop();
    });

    test("warns once per unregistered error name", async () => {
      const redis = createRedis();
      const warn = spyOn(console, "warn").mockImplementation(() => {});

      const wf = defineWorkflow({
        name: `sync-warn-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async ({ step }) => {
          await step("charge", async ({ fail }) => {
            fail(new CardDeclinedError("card declined"));
          });
        },
      });

      const first = await awaitStartSync(wf.startSync({}));
      const second = await awaitStartSync(wf.startSync({}));
      const warnings = warn.mock.calls.map(([message]) => String(message));

      warn.mockRestore();

      expect(first.error?.name).toBe("CardDeclinedError");
      expect(second.error?.name).toBe("CardDeclinedError");
      expect(first.error).not.toBeInstanceOf(CardDeclinedError);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("CardDeclinedError");

      await wf.stop();
    });

    test("legacy failed meta without error names reads as Error", async () => {
      const redis = createRedis();
      const name = `sync-legacy-${crypto.randomUUID()}`;

      const wf = defineWorkflow({
        name,
        redis,
        ...fast,
        errors: [CardDeclinedError],
        handler: async () => {
          throw new CardDeclinedError("old");
        },
      });

      const { executionId } = await wf.start({});
      await waitStatus(wf, executionId, "failed");

      await redis.send("HDEL", [
        `workflow:${name}:meta:${executionId}`,
        "errorName",
        "originalErrorName",
      ]);

      const result = await awaitStartSync(wf.startSync({}, { executionId }));

      expect(result.status).toBe("failed");
      expect(result.error?.name).toBe("Error");
      expect(result.error?.message).toBe("old");
      expect(result.error).not.toBeInstanceOf(CardDeclinedError);

      await wf.stop();
    });

    test("rejects error classes without a unique name or a no-argument constructor", () => {
      const redis = createRedis();

      class Unnamed extends Error {}

      class NativeName extends TypeError {}

      class EmptyName extends Error {
        public override name = "";
      }

      class NeedsArgs extends Error {
        public override name = "NeedsArgs";

        public constructor(detail: { code: string }) {
          super(detail.code);
        }
      }

      class OtherCardDeclined extends Error {
        public override name = "CardDeclinedError";
      }

      const define = (errors: WorkflowErrorClass[]) =>
        defineWorkflow({
          name: `sync-errors-${crypto.randomUUID()}`,
          redis,
          errors,
          handler: async () => null,
        });

      expect(() => define([Unnamed])).toThrow(
        "errors: Unnamed must set its own name",
      );
      expect(() => define([NativeName])).toThrow(WorkflowStoreError);
      expect(() => define([EmptyName])).toThrow(WorkflowStoreError);
      expect(() => define([NeedsArgs])).toThrow(
        "errors: NeedsArgs must be constructible without arguments: ",
      );
      expect(() => define([CardDeclinedError, OtherCardDeclined])).toThrow(
        'errors: more than one class is named "CardDeclinedError"',
      );
    });

    test("class naming itself in the constructor or prototype or getter is accepted", async () => {
      const redis = createRedis();

      class CtorNamed extends Error {
        public constructor(message?: string) {
          super(message);
          this.name = "CtorNamed";
        }
      }

      class ProtoNamed extends Error {}
      ProtoNamed.prototype.name = "ProtoNamed";

      class GetterNamed extends Error {
        public override get name() {
          return "GetterNamed";
        }
      }

      const wf = defineWorkflow({
        name: `sync-name-styles-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 0,
        errors: [CtorNamed, ProtoNamed, GetterNamed],
        handler: async ({ input, step }) => {
          await step("go", async ({ fail }) => {
            if (input === 0) fail(new CtorNamed("c"));
            if (input === 1) fail(new ProtoNamed("p"));
            fail(new GetterNamed("g"));
          });
        },
      });

      const ctor = await awaitStartSync(wf.startSync(0));
      expect(ctor.error).toBeInstanceOf(CtorNamed);

      const proto = await awaitStartSync(wf.startSync(1));
      expect(proto.error).toBeInstanceOf(ProtoNamed);

      const getter = await awaitStartSync(wf.startSync(2));
      expect(getter.error).toBeInstanceOf(GetterNamed);

      await wf.stop();
    });

    test("propagates validation errors instead of attaching", async () => {
      const redis = createRedis();

      const wf = defineWorkflow({
        name: `sync-validate-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async () => "ok",
      });

      await wf.start({}, { executionId: "exists" });

      await expect(
        wf.startSync({}, { executionId: "exists", partitionKey: "" }),
      ).rejects.toBeInstanceOf(WorkflowStoreError);

      await wf.stop();
    });

    test("returns original failure after compensation, not compensate error", async () => {
      const redis = createRedis();

      const wf = defineWorkflow({
        name: `sync-comp-${crypto.randomUUID()}`,
        redis,
        ...fast,
        retries: 0,
        handler: async ({ step }) => {
          await step("create", async () => "acct", {
            compensate: async () => {
              throw new Error("undo failed");
            },
          });

          await step("provision", async () => {
            throw new NonRetryableStepError("provision failed");
          });
        },
      });

      const result = await awaitStartSync(wf.startSync({}));

      expect(result.status).toBe("failed");
      expect(result.error).toBeInstanceOf(Error);
      expect(result.error?.message).toBe("provision failed");

      const execution = await wf.get(result.executionId);
      expect(execution.error).toBe("provision failed");
      expect(execution.compensationError).toBe("undo failed");

      await wf.stop();
    });

    test("parent step memoizes child startSync across replay", async () => {
      const redis = createRedis();
      const parentName = `sync-parent-${crypto.randomUUID()}`;
      let childStepRuns = 0;
      let parentStepRuns = 0;
      let release = false;

      const child = defineWorkflow<{ n: number }, { n: number }>({
        name: `sync-child-${crypto.randomUUID()}`,
        redis,
        ...fast,
        handler: async ({ input, step }) => {
          await step("work", async () => {
            childStepRuns++;
            return input.n;
          });
          return { n: input.n };
        },
      });

      const makeParent = () =>
        defineWorkflow<Record<string, never>, { n: number }>({
          name: parentName,
          redis,
          ...fast,
          handler: async ({ step }) => {
            const synced = await step("call-child", async () => {
              parentStepRuns++;
              const result = await child.startSync(
                { n: 7 },
                { executionId: "memo-child" },
              );

              if (result.status !== "completed") {
                throw new Error(`child ${result.status}`);
              }

              if (!result.result) {
                throw new Error("missing child result");
              }

              return result.result;
            });

            await step("hold", async ({ signal }) => {
              while (!release && !signal.aborted) {
                await sleep(10);
              }

              return "ok";
            });

            return synced;
          },
        });

      const parent = makeParent();
      const { executionId } = await parent.start({});

      await waitFor(async () => {
        const execution = await parent.get(executionId);
        return execution.steps.some((step) => step.name === "call-child");
      });

      expect(childStepRuns).toBe(1);
      expect(parentStepRuns).toBe(1);

      await parent.stop();
      await redis.del(`workflow:${parentName}:lease:${executionId}`);

      release = true;
      const parent2 = makeParent();
      const execution = await waitStatus(parent2, executionId, "completed");

      expect(execution.result).toEqual({ n: 7 });
      expect(childStepRuns).toBe(1);
      expect(parentStepRuns).toBe(1);

      await parent2.stop();
      await child.stop();
    });
  });
});
