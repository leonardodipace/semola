import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { WorkflowEngine } from "./engine.js";
import { eventTypes, storeHarnesses } from "./integration-helpers.js";
import type { WorkflowHandlerContext, WorkflowMeta } from "./types.js";

const sleep = (ms: number) => Bun.sleep(ms);

const waitFor = async (
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
) => {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const satisfied = await predicate();

    if (satisfied) return;

    await sleep(5);
  }

  throw new Error("waitFor timeout");
};

const baseMeta = (name: string, input = "{}"): WorkflowMeta => ({
  name,
  status: "pending",
  input,
  result: "",
  error: "",
  createdAt: String(Date.now()),
  updatedAt: String(Date.now()),
  completedAt: "",
  failedAt: "",
  cancelledAt: "",
  partitionKey: "",
  cancelRequestedAt: "",
});

describe.each(storeHarnesses())("WorkflowEngine ($kind)", (harness) => {
  beforeEach(harness.reset);
  afterEach(harness.close);

  test("runs a queued execution to completion", async () => {
    const workflowStore = harness.createStore();
    const name = `engine-happy-${crypto.randomUUID()}`;
    const store = workflowStore.open(name);
    const calls: string[] = [];

    const engine = new WorkflowEngine(
      {
        name,
        store: workflowStore,
        pollInterval: 5,
        lockTTL: 60_000,
        handler: async ({ step }) => {
          const value = await step("work", async () => {
            calls.push("work");
            return 42;
          });

          return value;
        },
      },
      store,
    );

    engine.start();

    const executionId = "e1";
    await store.createExecution(executionId, baseMeta(name));

    await waitFor(async () => {
      const meta = await store.getMeta(executionId);
      return meta?.status === "completed";
    });

    const meta = await store.getMeta(executionId);
    expect(meta?.result).toBe("42");
    expect(calls).toEqual(["work"]);

    await engine.stop();
  });

  test("stop aborts in-flight work without recording a failure and ends polling", async () => {
    const workflowStore = harness.createStore();
    const name = `engine-stop-${crypto.randomUUID()}`;
    const store = workflowStore.open(name);
    let started = false;
    let sawAbort = false;

    const engine = new WorkflowEngine(
      {
        name,
        store: workflowStore,
        pollInterval: 5,
        lockTTL: 60_000,
        retries: 3,
        handler: async ({ step }) => {
          await step("hang", async ({ signal }) => {
            started = true;

            while (!signal.aborted) {
              await sleep(10);
            }

            sawAbort = true;
            throw new Error("aborted");
          });
        },
      },
      store,
    );

    engine.start();

    const executionId = "e2";
    await store.createExecution(executionId, baseMeta(name));

    await waitFor(() => started);
    await engine.stop();

    expect(sawAbort).toBe(true);
    // An interrupted attempt is not a failure: it must not use up a retry.
    expect(await eventTypes(workflowStore, name, executionId)).toEqual([
      "WorkflowStarted",
      "StepStarted",
    ]);

    const runningMeta = await store.getMeta(executionId);

    expect(runningMeta?.status).toBe("running");

    await store.createExecution("e2-late", baseMeta(name));
    await sleep(100);

    const storedMeta = await store.getMeta("e2-late");

    expect(storedMeta?.status).toBe("pending");
  });

  test("stop resolves before start, twice, and without waiting out an idle poll", async () => {
    const workflowStore = harness.createStore();
    const name = `engine-stop-idle-${crypto.randomUUID()}`;

    const create = () =>
      new WorkflowEngine(
        {
          name,
          store: workflowStore,
          pollInterval: 60_000,
          handler: async () => {},
        },
        workflowStore.open(name),
      );

    await create().stop();

    const engine = create();
    engine.start();
    await sleep(20);
    await engine.stop();
    await engine.stop();
  });

  test("durable sleep schedules timer then completes after fire", async () => {
    const workflowStore = harness.createStore();
    const name = `engine-sleep-${crypto.randomUUID()}`;
    const store = workflowStore.open(name);

    const engine = new WorkflowEngine(
      {
        name,
        store: workflowStore,
        pollInterval: 5,
        lockTTL: 60_000,
        handler: async ({ sleep }) => {
          await sleep(50);
          return "slept";
        },
      },
      store,
    );

    engine.start();

    const executionId = "e4";
    await store.createExecution(executionId, baseMeta(name));

    await sleep(20);

    const sleepingMeta = await store.getMeta(executionId);

    expect(sleepingMeta?.status).not.toBe("completed");

    await waitFor(async () => {
      const meta = await store.getMeta(executionId);
      return meta?.status === "completed";
    }, 5000);

    const storedMeta = await store.getMeta(executionId);

    expect(storedMeta?.result).toBe('"slept"');

    await engine.stop();
  });

  test("stop returns after another replica finishes compensation", async () => {
    const workflowStore = harness.createStore();
    const name = `engine-stale-comp-${crypto.randomUUID()}`;
    const store = workflowStore.open(name);
    let compensateAttempts = 0;

    const handler = async ({ step }: WorkflowHandlerContext<unknown>) => {
      await step("create-vm", async () => ({ id: "vm-1" }), {
        compensate: async () => {
          compensateAttempts++;

          if (compensateAttempts < 2) {
            throw new Error("terminate busy");
          }
        },
      });

      await step("provision", async ({ fail }) => {
        fail(new Error("provision failed"));
      });
    };

    const engineA = new WorkflowEngine(
      {
        name,
        store: workflowStore,
        pollInterval: 60_000,
        lockTTL: 60_000,
        retentionTTL: Number.POSITIVE_INFINITY,
        retries: 1,
        retryBackoff: { baseDelay: 10_000, multiplier: 1, maxDelay: 10_000 },
        handler,
      },
      store,
    );

    const engineB = new WorkflowEngine(
      {
        name,
        store: workflowStore,
        pollInterval: 5,
        lockTTL: 60_000,
        retentionTTL: Number.POSITIVE_INFINITY,
        retries: 1,
        retryBackoff: { baseDelay: 5, multiplier: 1, maxDelay: 5 },
        handler,
      },
      workflowStore.open(name),
    );

    const executionId = "e-stale";
    await store.createExecution(executionId, baseMeta(name));

    engineA.start();

    await waitFor(() => compensateAttempts >= 1);
    // Until A releases, its backoff commit could overwrite the due time below.
    await waitFor(async () => {
      const held = await harness.heldLeases();

      return held.length === 0;
    });

    engineB.start();
    // Hand the compensate retry to engineB now instead of after A's backoff.
    await harness.setDueAt(name, executionId, Date.now());

    await waitFor(async () => {
      if (compensateAttempts < 2) return false;

      const meta = await store.getMeta(executionId);

      if (!meta) return true;

      return meta.status === "failed";
    });

    expect(compensateAttempts).toBe(2);

    const meta = await store.getMeta(executionId);
    expect(meta?.status).toBe("failed");
    expect(meta?.error).toBe("provision failed");

    await engineA.stop();
    await engineB.stop();
  });
});
