import { beforeEach, describe, expect, test } from "bun:test";
import { WorkflowStoreError } from "./errors.js";
import { listWorkflows } from "./index.js";
import { RETAINED_FOREVER, SEMOLA_REDIS_URL } from "./integration-helpers.js";
import { keys, redisStore } from "./redis.js";
import type { WorkflowMeta } from "./types.js";

describe("redisStore", () => {
  test("rejects starting inside a SQL transaction before sending anything", async () => {
    const sent: string[] = [];
    const store = redisStore({
      send: async (command) => {
        sent.push(command);
        return null;
      },
    }).open("redis-tx");
    const transaction = { unsafe: async () => [] };

    await expect(
      store.createExecution("e1", {} as WorkflowMeta, transaction),
    ).rejects.toThrow(
      new WorkflowStoreError(
        "this workflow store cannot start inside a transaction",
      ),
    );
    expect(sent).toEqual([]);
  });

  test("listWorkflows wraps a failed scan and a failed metadata read", async () => {
    const scanFails = redisStore({
      send: async () => {
        throw new Error("connection lost");
      },
    });

    await expect(listWorkflows(scanFails)).rejects.toThrow(
      new WorkflowStoreError(
        "Unable to list workflow executions: connection lost",
      ),
    );

    const readFails = redisStore({
      send: async (command) => {
        if (command === "SCAN") return ["0", ["workflow:n:meta:e1"]];

        throw new Error("connection lost");
      },
    });

    await expect(listWorkflows(readFails)).rejects.toThrow(
      new WorkflowStoreError(
        "Unable to list workflow executions: connection lost",
      ),
    );
  });
});

// Wire-level guarantees the store-neutral suite cannot see.
describe.skipIf(!SEMOLA_REDIS_URL)("redisStore on Redis", () => {
  const redis = new Bun.RedisClient(SEMOLA_REDIS_URL);
  const meta = (name: string) =>
    ({
      name,
      status: "pending",
      input: "{}",
      result: "",
      error: "",
      createdAt: String(Date.now()),
      updatedAt: String(Date.now()),
      completedAt: "",
      failedAt: "",
      cancelledAt: "",
      partitionKey: "",
      cancelRequestedAt: "",
    }) satisfies WorkflowMeta;

  beforeEach(async () => {
    await redis.send("FLUSHDB", []);
  });

  test("claimDue pushes a busy execution out to its lease expiry", async () => {
    const name = "redis-claim-busy";
    const store = redisStore(redis).open(name);

    await store.createExecution("e1", meta(name));
    await redis.send("SET", [keys.lease(name, "e1"), "other", "PX", "5000"]);

    expect(await store.claimDue("t1", 60_000)).toBeNull();

    // Not retried on every poll while the other worker holds it.
    const score = Number(await redis.zscore(keys.due(name), "e1"));

    expect(score).toBeGreaterThan(Date.now() + 4_000);
    expect(score).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  test("a terminal commit is one script that expires history with meta, and resume persists both", async () => {
    const name = "redis-terminal";
    const sends: string[] = [];
    const store = redisStore({
      send: (command, args) => {
        sends.push(command);
        return redis.send(command, args);
      },
    }).open(name);

    await store.createExecution("e1", meta(name));
    await store.claimDue("owner", 60_000);

    sends.length = 0;

    await store.commit({
      executionId: "e1",
      leaseToken: "owner",
      events: [{ type: "WorkflowFailed", error: "boom", timestamp: 2 }],
      fields: { status: "failed", error: "boom", failedAt: "2" },
      retention: { ttlMs: 60_000 },
    });

    expect(sends).toEqual(["EVAL"]);
    expect(await redis.pttl(keys.history(name, "e1"))).toBeGreaterThan(0);

    await store.resumeExecution("e1");

    expect(await redis.pttl(keys.meta(name, "e1"))).toBe(RETAINED_FOREVER);
    expect(await redis.pttl(keys.history(name, "e1"))).toBe(RETAINED_FOREVER);
  });
});
