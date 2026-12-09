import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { WorkflowEngine } from "./engine.js";
import {
  closeRedis,
  createRedis,
  resetRedis,
  SEMOLA_REDIS_URL,
} from "./integration-helpers.js";
import { WorkflowStore } from "./store.js";
import type { WorkflowMeta } from "./types.js";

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

describe.skipIf(!SEMOLA_REDIS_URL)("WorkflowEngine", () => {
  beforeEach(resetRedis);
  afterEach(closeRedis);

  test("runs a queued execution to completion", async () => {
    const redis = createRedis();
    const name = `engine-happy-${crypto.randomUUID()}`;
    const store = new WorkflowStore(redis, name);
    const calls: string[] = [];

    const engine = new WorkflowEngine(
      {
        name,
        redis,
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
});
