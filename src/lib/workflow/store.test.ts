import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { RETAINED_FOREVER, storeHarnesses } from "./integration-helpers.js";
import type {
  CommitRetention,
  ExecutionStore,
  WorkflowListOptions,
  WorkflowMeta,
} from "./types.js";

const baseMeta = (name: string) =>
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

const parse = (rows: string[]) =>
  rows.map((raw) => JSON.parse(raw) as { type: string });

const commitFailed = async (
  store: ExecutionStore,
  executionId: string,
  retention: CommitRetention = {},
) => {
  await store.claimDue("owner", 60_000);

  const committed = await store.commit({
    executionId,
    leaseToken: "owner",
    events: [{ type: "WorkflowFailed", error: "boom", timestamp: 2 }],
    fields: {
      status: "failed",
      error: "boom",
      errorName: "BoomError",
      failedAt: "2",
    },
    retention,
  });

  await store.releaseLease({
    executionId,
    token: "owner",
    ttlMs: 60_000,
    dueAt: Date.now(),
  });

  return committed;
};

const createFailed = async (
  store: ExecutionStore,
  name: string,
  executionId: string,
  retention: CommitRetention = {},
) => {
  await store.createExecution(executionId, baseMeta(name));
  await commitFailed(store, executionId, retention);
};

describe.each(storeHarnesses())("ExecutionStore ($kind)", (harness) => {
  beforeEach(harness.reset);
  afterEach(harness.close);

  test("createExecution writes meta, WorkflowStarted and a due entry together", async () => {
    const name = "store-create";
    const store = harness.createStore().open(name);
    const meta = { ...baseMeta(name), input: '{"a":1}', partitionKey: "p" };

    expect(await store.createExecution("exec-1", meta)).toBe(true);
    expect(
      await store.createExecution("exec-1", { ...meta, input: '{"a":2}' }),
    ).toBe(false);

    const storedMeta = await store.getMeta("exec-1");

    expect(storedMeta?.input).toBe('{"a":1}');
    const history = await store.loadHistory("exec-1");

    expect(history.map((raw) => JSON.parse(raw))).toEqual([
      { type: "WorkflowStarted", timestamp: Number(meta.createdAt) },
    ]);
    expect(await harness.dueIds(name)).toEqual(["exec-1"]);
  });

  test("createExecution writes nothing when the store rejects the write", async () => {
    const name = "store-create-fail";
    const store = harness.createStore().open(name);

    harness.failNext("createExecution");

    await expect(
      store.createExecution("exec-1", baseMeta(name)),
    ).rejects.toMatchObject({
      name: "WorkflowStoreError",
      message: expect.stringMatching(/^Unable to create execution exec-1/),
    });

    expect(await store.getMeta("exec-1")).toBeNull();
    expect(await store.loadHistory("exec-1")).toEqual([]);
    expect(await harness.dueIds(name)).toEqual([]);
  });

  test("createExecution reuses the id of an expired execution", async () => {
    const name = "store-create-reuse";
    const store = harness.createStore().open(name);

    await createFailed(store, name, "exec-1", {
      ttlMs: 60_000,
      trackedAt: 1,
    });
    await harness.expireNow(name, "exec-1");

    expect(await store.createExecution("exec-1", baseMeta(name))).toBe(true);

    // The expired run is no longer tracked, so trimming cannot unlink this one.
    await store.trimTerminal(0);

    const storedMeta = await store.getMeta("exec-1");

    expect(storedMeta?.status).toBe("pending");
    expect(await store.loadHistory("exec-1")).toHaveLength(1);
    expect(await harness.dueIds(name)).toEqual(["exec-1"]);
  });

  test("claimDue leases one due execution and pushes its due score out", async () => {
    const name = "store-claim";
    const store = harness.createStore().open(name);
    const score = async (id: string) => {
      const rows = await harness.dueIds(name, 0, Date.now());
      return rows.includes(id);
    };

    await store.createExecution("e1", baseMeta(name));
    await harness.setDueAt(name, "ghost", 1);

    const [first, second] = await Promise.all([
      store.claimDue("t1", 60_000),
      store.claimDue("t2", 60_000),
    ]);

    expect(first).toBe("e1");
    expect(second).toBeNull();
    expect(await harness.leaseOwner(name, "e1")).toBe("t1");
    expect(await score("e1")).toBe(false);
    expect(await harness.dueIds(name)).toEqual(["e1"]);

    expect(
      await store.extendLease({ executionId: "e1", token: "t2", ttlMs: 1 }),
    ).toBe(false);
    expect(
      await store.extendLease({
        executionId: "e1",
        token: "t1",
        ttlMs: 60_000,
      }),
    ).toBe(true);

    await store.releaseLease({
      executionId: "e1",
      token: "t2",
      ttlMs: 60_000,
      dueAt: Date.now(),
    });
    expect(await harness.leaseOwner(name, "e1")).toBe("t1");

    await store.releaseLease({
      executionId: "e1",
      token: "t1",
      ttlMs: 60_000,
      dueAt: Date.now(),
    });
    expect(await harness.leaseOwner(name, "e1")).toBeNull();
    expect(await score("e1")).toBe(true);

    // Release only ever lowers the score: it stays at the claim's +60s.
    await store.claimDue("t3", 60_000);
    await store.releaseLease({
      executionId: "e1",
      token: "t3",
      ttlMs: 60_000,
      dueAt: Date.now() + 120_000,
    });
    expect(await harness.dueIds(name, 0, Date.now() + 60_000)).toEqual(["e1"]);
  });

  test("claimDue skips a busy execution until its lease expires", async () => {
    const name = "store-claim-busy";
    const store = harness.createStore().open(name);

    await store.createExecution("e1", baseMeta(name));
    await harness.takeLease(name, "e1", "other", 50);

    expect(await store.claimDue("t1", 60_000)).toBeNull();

    await Bun.sleep(60);

    expect(await store.claimDue("t1", 60_000)).toBe("e1");
  });

  test("a released or lapsed lease cannot be extended, or released again, by its old holder", async () => {
    const name = "store-lease-lapse";
    const store = harness.createStore().open(name);
    const extend = (token: string) =>
      store.extendLease({ executionId: "e1", token, ttlMs: 60_000 });

    await store.createExecution("e1", baseMeta(name));
    await store.claimDue("t1", 60_000);
    await store.releaseLease({
      executionId: "e1",
      token: "t1",
      ttlMs: 60_000,
      dueAt: Date.now(),
    });

    expect(await extend("t1")).toBe(false);
    expect(await harness.leaseOwner(name, "e1")).toBeNull();
    expect(await harness.dueIds(name, 0, Date.now())).toEqual(["e1"]);

    await store.claimDue("t2", 150);
    await Bun.sleep(200);

    expect(await extend("t2")).toBe(false);
    expect(await harness.leaseOwner(name, "e1")).toBeNull();
    expect(await store.claimDue("t3", 60_000)).toBe("e1");

    await store.releaseLease({
      executionId: "e1",
      token: "t2",
      ttlMs: 60_000,
      dueAt: Date.now(),
    });

    expect(await extend("t2")).toBe(false);
    expect(await harness.leaseOwner(name, "e1")).toBe("t3");
    expect(await harness.dueIds(name, 0, Date.now())).toEqual([]);
  });

  test("a heartbeat racing the release never leaves the lease held or the due time pushed out", async () => {
    for (let round = 0; round < 15; round++) {
      const name = `store-lease-race-${round}`;
      const store = harness.createStore().open(name);
      const other = harness.createStore().open(name);
      const executionId = "e1";
      const dueAt = Date.now();

      await store.createExecution(executionId, baseMeta(name));
      await store.claimDue("owner", 60_000);

      await Promise.all([
        other.extendLease({ executionId, token: "owner", ttlMs: 60_000 }),
        store.releaseLease({
          executionId,
          token: "owner",
          ttlMs: 60_000,
          dueAt,
        }),
      ]);

      expect(await harness.leaseOwner(name, executionId)).toBeNull();
      expect(await harness.dueAt(name, executionId)).toBeLessThanOrEqual(dueAt);
    }
  });

  test("list filters by name, status, partition key and createdAt range, newest first", async () => {
    const workflowStore = harness.createStore();
    const orders = workflowStore.open("list-orders");
    const users = workflowStore.open("list-users");
    const create = (
      store: ExecutionStore,
      name: string,
      id: string,
      createdAt: number,
      partitionKey: string,
    ) =>
      store.createExecution(id, {
        ...baseMeta(name),
        createdAt: String(createdAt),
        partitionKey,
      });
    const ids = async (options: WorkflowListOptions) => {
      const items = await workflowStore.list(options);

      return items.map((item) => item.id);
    };

    await create(orders, "list-orders", "o1", 1000, "p1");
    await create(orders, "list-orders", "o2", 2000, "p2");
    await create(users, "list-users", "u3", 3000, "p1");
    await commitFailed(orders, "o1");

    expect(await ids({})).toEqual(["u3", "o2", "o1"]);
    expect(await ids({ name: "list-orders" })).toEqual(["o2", "o1"]);
    expect(await ids({ name: ["list-users", "list-orders"] })).toEqual([
      "u3",
      "o2",
      "o1",
    ]);
    expect(await ids({ status: "failed" })).toEqual(["o1"]);
    expect(await ids({ partitionKey: "p1" })).toEqual(["u3", "o1"]);
    expect(await ids({ createdAfter: 1000, createdBefore: 3000 })).toEqual([
      "o2",
    ]);
    expect(await ids({ limit: 2 })).toEqual(["u3", "o2"]);
    expect(await ids({ name: [] })).toEqual([]);
    expect(await ids({ partitionKey: [] })).toEqual([]);

    const [failed] = await workflowStore.list({ status: "failed" });

    expect(failed).toEqual({
      id: "o1",
      name: "list-orders",
      status: "failed",
      createdAt: 1000,
      updatedAt: expect.any(Number),
      completedAt: null,
      failedAt: 2,
      cancelledAt: null,
    });
  });

  test("list finds a workflow whose name has glob and SQL pattern characters", async () => {
    const workflowStore = harness.createStore();
    const names = ["wf[1]", "wf*", "wf?", "wf%", "wf_", "wf'\"\\"];

    for (const name of names) {
      await workflowStore.open(name).createExecution("x", baseMeta(name));
    }

    expect(await workflowStore.list({})).toHaveLength(names.length);

    for (const name of names) {
      const listed = await workflowStore.list({ name });

      expect(listed.map((item) => item.name)).toEqual([name]);
    }
  });

  test("list breaks createdAt ties by id in code unit order", async () => {
    const workflowStore = harness.createStore();
    const store = workflowStore.open("list-ties");
    const ids = ["a", "B", "Z", "_", "b", "a1", "A"];

    for (const id of ids) {
      await store.createExecution(id, {
        ...baseMeta("list-ties"),
        createdAt: "5000",
      });
    }

    const listed = await workflowStore.list({ name: "list-ties" });

    expect(listed.map((item) => item.id)).toEqual([...ids].sort().reverse());
  });

  test("list counts only live executions toward the limit across many names", async () => {
    const workflowStore = harness.createStore();
    const names = Array.from(
      { length: 10 },
      (_, index) => `list-many-${index}`,
    );
    const create = (name: string, slot: number, createdAt: number) =>
      workflowStore.open(name).createExecution(`${name}-${slot}`, {
        ...baseMeta(name),
        createdAt: String(createdAt),
      });

    for (const [index, name] of names.entries()) {
      if (name === "list-many-9") continue;

      for (const slot of [0, 1, 2]) {
        await create(name, slot, 1000 + index * 10 + slot);
      }
    }

    // The two newest runs expire, so the limit has to reach past them.
    const newest = workflowStore.open("list-many-9");

    for (const slot of [2, 1]) {
      await create("list-many-9", slot, 1090 + slot);
      await commitFailed(newest, `list-many-9-${slot}`, { ttlMs: 60_000 });
      await harness.expireNow("list-many-9", `list-many-9-${slot}`);
    }

    await create("list-many-9", 0, 1090);

    const top = await workflowStore.list({ limit: 7 });

    expect(top.map((item) => item.id)).toEqual([
      "list-many-9-0",
      "list-many-8-2",
      "list-many-8-1",
      "list-many-8-0",
      "list-many-7-2",
      "list-many-7-1",
      "list-many-7-0",
    ]);

    const some = await workflowStore.list({
      name: ["list-many-1", "list-many-3", "list-many-5"],
      limit: 4,
    });

    expect(some.map((item) => item.id)).toEqual([
      "list-many-5-2",
      "list-many-5-1",
      "list-many-5-0",
      "list-many-3-2",
    ]);
    expect(await workflowStore.list({ limit: 1000 })).toHaveLength(28);
  });

  test("concurrent createExecution creates once", async () => {
    const name = "store-create-race";
    const store = harness.createStore().open(name);
    const executionId = "exec-race";
    const meta = baseMeta(name);

    const results = await Promise.all([
      store.createExecution(executionId, meta),
      store.createExecution(executionId, meta),
      store.createExecution(executionId, meta),
    ]);

    expect(results.filter((value) => value)).toHaveLength(1);
    expect(await store.getMeta(executionId)).not.toBeNull();
    expect(await store.loadHistory(executionId)).toHaveLength(1);
    expect(await harness.dueIds(name)).toEqual([executionId]);
  });

  test("concurrent createExecution of an expired id creates once", async () => {
    const name = "store-create-expired-race";
    const store = harness.createStore().open(name);

    await createFailed(store, name, "exec-1", { ttlMs: 60_000, trackedAt: 1 });
    await harness.expireNow(name, "exec-1");

    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        harness
          .createStore()
          .open(name)
          .createExecution("exec-1", baseMeta(name)),
      ),
    );

    expect(results.filter((value) => value)).toHaveLength(1);
    expect(await store.loadHistory("exec-1")).toHaveLength(1);

    const storedMeta = await store.getMeta("exec-1");

    expect(storedMeta?.status).toBe("pending");
  });

  test("replicas claiming together never share an execution", async () => {
    const name = "store-claim-race";
    const stores = [1, 2, 3].map(() => harness.createStore().open(name));

    for (const id of ["e1", "e2", "e3", "e4"]) {
      await stores[0]?.createExecution(id, baseMeta(name));
    }

    const claimed = await Promise.all(
      [0, 1, 2, 0, 1, 2].map((index) =>
        stores[index]?.claimDue(`t${index}-${Math.random()}`, 60_000),
      ),
    );
    const taken = claimed.filter((id) => id);

    expect(taken).toHaveLength(4);
    expect(new Set(taken).size).toBe(4);
  });

  test("replicas acquiring capacity together never pass the limit", async () => {
    const name = "store-capacity-race";
    const stores = [1, 2, 3].map(() => harness.createStore().open(name));
    const ids = ["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8"];

    for (const id of ids) {
      await stores[0]?.createExecution(id, baseMeta(name));
    }

    const results = await Promise.all(
      ids.map((id, index) =>
        stores[index % 3]?.acquireCapacity("k", id, 3, 60_000),
      ),
    );

    expect(results.filter((admitted) => admitted)).toHaveLength(3);
    expect(await harness.slotHolders(name, "k")).toHaveLength(3);
  });

  test("acquireCapacity admits up to the limit, refreshes holders, drops expired", async () => {
    const name = "store-capacity";
    const store = harness.createStore().open(name);

    for (const id of ["e1", "e2", "e3", "e4"]) {
      await store.createExecution(id, baseMeta(name));
    }

    expect(await store.acquireCapacity("k", "e1", 1, 60_000)).toBe(true);
    expect(await store.acquireCapacity("k", "e2", 1, 60_000)).toBe(false);
    expect(await store.acquireCapacity("k", "e2", 2, 60_000)).toBe(true);
    // A holder re-acquiring is a refresh, even when the key is full.
    expect(await store.acquireCapacity("k", "e1", 1, -1)).toBe(true);
    // e1 now expired, so a full key at limit 2 frees up for e3.
    expect(await store.acquireCapacity("k", "e3", 2, 60_000)).toBe(true);
    expect(await store.acquireCapacity("other", "e4", 1, 60_000)).toBe(true);
  });

  test("terminal commit frees the capacity slot in the same call", async () => {
    const name = "store-capacity-terminal";
    const store = harness.createStore().open(name);
    const slots = () => harness.slotHolders(name, "k");

    await store.createExecution("e1", baseMeta(name));
    await store.claimDue("owner", 60_000);
    await store.acquireCapacity("k", "e1", 1, 60_000);

    expect(await slots()).toEqual(["e1"]);

    let commits = 0;

    harness.intercept("commit", () => {
      commits++;
    });

    await store.commit({
      executionId: "e1",
      leaseToken: "owner",
      capacityKey: "k",
      events: [{ type: "WorkflowCompleted", result: '"ok"', timestamp: 2 }],
      fields: { status: "completed", result: '"ok"' },
      retention: {},
    });

    expect(commits).toBe(1);
    expect(await slots()).toEqual([]);
  });

  test("releasing with a due time keeps the slot until due + ttl", async () => {
    const name = "store-capacity-release";
    const store = harness.createStore().open(name);
    const dueAt = Date.now() + 10_000;
    const slotsUntil = (at: number) => harness.slotHolders(name, "k", at);

    await store.createExecution("e1", baseMeta(name));
    await store.claimDue("owner", 60_000);
    await store.acquireCapacity("k", "e1", 1, 60_000);
    await store.releaseLease({
      executionId: "e1",
      token: "owner",
      ttlMs: 60_000,
      capacityKey: "k",
      dueAt,
    });

    expect(await slotsUntil(dueAt + 60_000)).toEqual(["e1"]);
    expect(await slotsUntil(dueAt + 60_001)).toEqual([]);
  });

  test("committing a due time keeps the slot until due + slot ttl without a release", async () => {
    const name = "store-capacity-commit";
    const store = harness.createStore().open(name);
    const dueAt = Date.now() + 10_000;
    const slotsUntil = (at: number) => harness.slotHolders(name, "k", at);

    await store.createExecution("e1", baseMeta(name));
    await store.claimDue("owner", 60_000);
    await store.acquireCapacity("k", "e1", 1, 60_000);
    await store.commit({
      executionId: "e1",
      leaseToken: "owner",
      capacityKey: "k",
      dueAt,
      slotTtlMs: 60_000,
    });

    expect(await slotsUntil(dueAt + 60_000)).toEqual(["e1"]);
    expect(await slotsUntil(dueAt + 60_001)).toEqual([]);
  });

  test("committing a due time does not take a slot the execution does not hold", async () => {
    const name = "store-capacity-commit-unheld";
    const store = harness.createStore().open(name);

    await store.createExecution("e1", baseMeta(name));
    await store.claimDue("owner", 60_000);
    await store.commit({
      executionId: "e1",
      leaseToken: "owner",
      capacityKey: "k",
      dueAt: Date.now() + 10_000,
      slotTtlMs: 60_000,
    });

    expect(await harness.slotHolders(name, "k")).toEqual([]);
  });

  test("a heartbeat after a wait's commit does not shorten the slot", async () => {
    const name = "store-capacity-heartbeat";
    const store = harness.createStore().open(name);
    const dueAt = Date.now() + 10_000;
    const slotsUntil = (at: number) => harness.slotHolders(name, "k", at);

    await store.createExecution("e1", baseMeta(name));
    await store.claimDue("owner", 60_000);
    await store.acquireCapacity("k", "e1", 1, 60_000);
    await store.commit({
      executionId: "e1",
      leaseToken: "owner",
      capacityKey: "k",
      dueAt,
      slotTtlMs: 60_000,
    });
    await store.extendLease({
      executionId: "e1",
      token: "owner",
      ttlMs: 60_000,
      capacityKey: "k",
    });

    expect(await slotsUntil(dueAt + 60_000)).toEqual(["e1"]);
  });

  test("commit writes events and meta only while holding the lease", async () => {
    const name = "store-commit-fence";
    const store = harness.createStore().open(name);
    const executionId = "exec-fence";

    await store.createExecution(executionId, baseMeta(name));
    await store.claimDue("owner", 60_000);

    const blocked = await store.commit({
      executionId,
      leaseToken: "intruder",
      events: [{ type: "WorkflowCompleted", result: '"x"', timestamp: 2 }],
      fields: { status: "completed", result: '"x"' },
      retention: { ttlMs: 0 },
    });

    expect(blocked).toEqual({ committed: false });

    const pendingMeta = await store.getMeta(executionId);

    expect(pendingMeta?.status).toBe("pending");
    expect(await store.loadHistory(executionId)).toHaveLength(1);
    expect(await harness.dueIds(name)).toEqual([executionId]);

    const ok = await store.commit({
      executionId,
      leaseToken: "owner",
      events: [
        {
          type: "CompensationStarted",
          reason: "failed",
          error: "boom",
          stepIds: ["a0"],
          timestamp: 2,
        },
      ],
      fields: { status: "compensating", error: "boom" },
    });

    expect(ok).toEqual({ committed: true, cancelRequested: false });

    const storedMeta = await store.getMeta(executionId);

    expect(storedMeta?.status).toBe("compensating");
    expect(parse(await store.loadHistory(executionId)).at(-1)?.type).toBe(
      "CompensationStarted",
    );
    expect(await harness.dueIds(name)).toEqual([executionId]);
    expect(await harness.retainedMs(name, executionId)).toBe(RETAINED_FOREVER);
  });

  test("terminal commit appends, updates meta, leaves the due set and retains in one call", async () => {
    const name = "store-commit-terminal";
    const store = harness.createStore().open(name);
    const executionId = "exec-done";

    await store.createExecution(executionId, baseMeta(name));
    await store.claimDue("owner", 60_000);

    const committed = await store.commit({
      executionId,
      leaseToken: "owner",
      events: [{ type: "WorkflowCompleted", result: '"ok"', timestamp: 5 }],
      fields: { status: "completed", result: '"ok"', completedAt: "5" },
      retention: { ttlMs: 60_000, trackedAt: 5 },
    });

    expect(committed).toEqual({ committed: true, cancelRequested: false });

    const meta = await store.getMeta(executionId);
    expect(meta?.status).toBe("completed");
    expect(meta?.result).toBe('"ok"');
    expect(
      parse(await store.loadHistory(executionId)).map((e) => e.type),
    ).toEqual(["WorkflowStarted", "WorkflowCompleted"]);
    expect(await harness.dueIds(name)).toEqual([]);
    expect(await harness.retainedMs(name, executionId)).toBeGreaterThan(0);
    expect(await harness.terminalIds(name)).toEqual([executionId]);
    expect(await harness.leaseOwner(name, executionId)).toBe("owner");
  });

  test("terminal commit accepts fractional and huge ttls without aborting the script", async () => {
    const name = "store-commit-frac";
    const store = harness.createStore().open(name);

    // PEXPIRE rejects both; a rejected call would fail the commit after its
    // history and meta writes already applied.
    for (const [executionId, ttlMs] of [
      ["exec-frac", 1500.5],
      ["exec-huge", 1e300],
    ] as const) {
      await store.createExecution(executionId, baseMeta(name));

      expect(await commitFailed(store, executionId, { ttlMs })).toEqual({
        committed: true,
        cancelRequested: false,
      });

      const storedMeta = await store.getMeta(executionId);

      expect(storedMeta?.status).toBe("failed");
      expect(await harness.retainedMs(name, executionId)).toBeGreaterThan(0);
    }

    expect(await harness.retainedMs(name, "exec-frac")).toBeLessThanOrEqual(
      1501,
    );
    expect(await harness.dueIds(name)).toEqual([]);
  });

  test("resumeExecution resumes failed then rejects non-failed status", async () => {
    const name = "store-resume";
    const store = harness.createStore().open(name);
    const executionId = "exec-resume";

    await createFailed(store, name, executionId);
    expect(await harness.dueIds(name)).toEqual([]);

    expect(await store.resumeExecution(executionId)).toBe("resumed");

    const meta = await store.getMeta(executionId);
    expect(meta?.status).toBe("pending");
    expect(meta?.error).toBe("");
    expect(meta?.errorName).toBe("");
    expect(meta?.failedAt).toBe("");
    expect(
      parse(await store.loadHistory(executionId)).map((e) => e.type),
    ).toEqual(["WorkflowStarted", "WorkflowFailed", "WorkflowResumed"]);
    expect(await harness.dueIds(name)).toEqual([executionId]);

    expect(await store.resumeExecution(executionId)).toBe("pending");
    expect(await store.loadHistory(executionId)).toHaveLength(3);
  });

  test("resumeExecution rejects an execution that started an unwind", async () => {
    const name = "store-resume-unwound";
    const store = harness.createStore().open(name);
    const executionId = "exec-unwound";

    await store.createExecution(executionId, baseMeta(name));
    await store.claimDue("owner", 60_000);
    await store.commit({
      executionId,
      leaseToken: "owner",
      events: [
        {
          type: "CompensationStarted",
          reason: "failed",
          error: "boom",
          stepIds: ["a0"],
          timestamp: 2,
        },
      ],
      fields: { status: "compensating", error: "boom", unwoundAt: "2" },
    });

    expect(await store.resumeExecution(executionId)).toBe("unwound");

    await store.commit({
      executionId,
      leaseToken: "owner",
      events: [{ type: "WorkflowFailed", error: "boom", timestamp: 3 }],
      fields: { status: "failed", failedAt: "3" },
      retention: { ttlMs: 60_000 },
    });

    // Failed again, but the unwind already undid completed steps.
    expect(await store.resumeExecution(executionId)).toBe("unwound");

    const storedMeta = await store.getMeta(executionId);

    expect(storedMeta?.status).toBe("failed");
    expect(await store.loadHistory(executionId)).toHaveLength(3);
    expect(await harness.retainedMs(name, executionId)).toBeGreaterThan(0);
    expect(await harness.dueIds(name)).toEqual([]);
  });

  test("requestCancel flags pending/running executions and makes them due", async () => {
    const name = "store-cancel";
    const store = harness.createStore().open(name);

    await store.createExecution("exec-c", baseMeta(name));

    const first = await store.requestCancel("exec-c");
    const metaAfterFirst = await store.getMeta("exec-c");
    const firstAt = metaAfterFirst?.cancelRequestedAt;
    const second = await store.requestCancel("exec-c");

    expect(first?.accepted).toBe(true);
    expect(first?.status).toBe("pending");
    expect(second?.accepted).toBe(true);
    expect(firstAt).not.toBe("");

    const storedMeta = await store.getMeta("exec-c");

    expect(storedMeta?.cancelRequestedAt).toBe(firstAt);
    expect(await harness.dueIds(name)).toEqual(["exec-c"]);
    expect(await store.loadHistory("exec-c")).toHaveLength(1);
    expect(await store.requestCancel("missing")).toBeNull();
  });

  test("requestCancel writes nothing on terminal or compensating executions", async () => {
    const name = "store-cancel-closed";
    const store = harness.createStore().open(name);

    await createFailed(store, name, "exec-failed");
    await store.createExecution("exec-comp", baseMeta(name));
    await store.claimDue("owner", 60_000);
    await store.commit({
      executionId: "exec-comp",
      leaseToken: "owner",
      fields: { status: "compensating" },
    });

    for (const [executionId, status] of [
      ["exec-failed", "failed"],
      ["exec-comp", "compensating"],
    ] as const) {
      const result = await store.requestCancel(executionId);

      expect(result?.accepted).toBe(false);
      expect(result?.status).toBe(status);

      const storedMeta = await store.getMeta(executionId);

      expect(storedMeta?.cancelRequestedAt).toBe("");
    }

    // exec-comp keeps its claimed visibility timeout; nothing became due.
    expect(await harness.dueIds(name, 0, Date.now())).toEqual([]);
  });

  test("commit reports a cancel requested while the lease was held", async () => {
    const name = "store-commit-cancel";
    const store = harness.createStore().open(name);

    await store.createExecution("exec-1", baseMeta(name));
    await store.claimDue("owner", 60_000);

    const before = await store.commit({
      executionId: "exec-1",
      leaseToken: "owner",
      fields: { status: "running" },
    });

    await store.requestCancel("exec-1");

    const after = await store.commit({
      executionId: "exec-1",
      leaseToken: "owner",
      events: [
        {
          type: "StepStarted",
          stepId: "a0",
          stepName: "one",
          attempt: 1,
          timestamp: 2,
        },
      ],
    });
    const fenced = await store.commit({
      executionId: "exec-1",
      leaseToken: "intruder",
      events: [
        {
          type: "StepStarted",
          stepId: "a1",
          stepName: "two",
          attempt: 1,
          timestamp: 3,
        },
      ],
    });

    expect(before).toEqual({ committed: true, cancelRequested: false });
    expect(after).toEqual({ committed: true, cancelRequested: true });
    expect(fenced).toEqual({ committed: false });
  });

  test("resumeExecution clears a cancel request that landed before the failure", async () => {
    const name = "store-resume-cancel";
    const store = harness.createStore().open(name);

    await store.createExecution("exec-1", baseMeta(name));
    await store.requestCancel("exec-1");
    await commitFailed(store, "exec-1");

    const cancelledMeta = await store.getMeta("exec-1");

    expect(cancelledMeta?.cancelRequestedAt).not.toBe("");

    await store.resumeExecution("exec-1");

    const storedMeta = await store.getMeta("exec-1");

    expect(storedMeta?.cancelRequestedAt).toBe("");
  });

  test("concurrent resumeExecution resumes once", async () => {
    const name = "store-resume-race";
    const executionId = "exec-resume-race";
    const store = harness.createStore().open(name);

    await createFailed(store, name, executionId);

    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        harness.createStore().open(name).resumeExecution(executionId),
      ),
    );

    expect(results.filter((result) => result === "resumed")).toHaveLength(1);
    expect(
      parse(await store.loadHistory(executionId)).map((e) => e.type),
    ).toEqual(["WorkflowStarted", "WorkflowFailed", "WorkflowResumed"]);
  });

  test("requestCancel racing a commit is seen by one of them", async () => {
    const name = "store-cancel-race";
    const executionId = "exec-cancel-race";
    const store = harness.createStore().open(name);
    const other = harness.createStore().open(name);

    await store.createExecution(executionId, baseMeta(name));
    await store.claimDue("owner", 60_000);

    const [committed, cancelled] = await Promise.all([
      store.commit({
        executionId,
        leaseToken: "owner",
        events: [{ type: "WorkflowResumed", timestamp: 1 }],
        fields: { status: "running" },
        dueAt: Date.now() + 60_000,
      }),
      other.requestCancel(executionId),
    ]);

    expect(cancelled?.accepted).toBe(true);
    expect(committed.committed).toBe(true);

    if (committed.committed) {
      if (!committed.cancelRequested) {
        expect(await harness.dueIds(name, 0, Date.now())).toEqual([
          executionId,
        ]);
      }
    }

    const storedMeta = await store.getMeta(executionId);

    expect(storedMeta?.cancelRequestedAt).not.toBe("");
  });

  test("commit keeps an error text with unicode, replacing NUL where the store cannot hold it", async () => {
    const name = "store-odd-text";
    const store = harness.createStore().open(name);
    const text = "bad\u0000value \u{1F600} \\u0000 'quote' \"dq\" \n line";

    await store.createExecution("exec-1", baseMeta(name));
    await store.claimDue("owner", 60_000);

    const committed = await store.commit({
      executionId: "exec-1",
      leaseToken: "owner",
      fields: { status: "failed", error: text, errorName: "E" },
      retention: {},
    });

    expect(committed.committed).toBe(true);
    // Postgres jsonb cannot hold NUL, so that store writes U+FFFD instead.

    const storedMeta = await store.getMeta("exec-1");
    const stored = storedMeta?.error ?? "";

    expect([text, text.replace("\u0000", "�")]).toContain(stored);
  });

  test("an expired execution reads as gone to every call", async () => {
    const name = "store-expired-gone";
    const workflowStore = harness.createStore();
    const store = workflowStore.open(name);

    await createFailed(store, name, "exec-1", { ttlMs: 60_000, trackedAt: 1 });
    await harness.expireNow(name, "exec-1");

    expect(await store.getMeta("exec-1")).toBeNull();
    expect(await store.loadHistory("exec-1")).toEqual([]);
    expect(await store.requestCancel("exec-1")).toBeNull();
    expect(await store.resumeExecution("exec-1")).toBeNull();
    expect(await workflowStore.list({ name })).toEqual([]);
  });

  test("the same execution id under two workflow names stays separate", async () => {
    const workflowStore = harness.createStore();
    const first = workflowStore.open("store-twin-a");
    const second = workflowStore.open("store-twin-b");

    await first.createExecution("same", baseMeta("store-twin-a"));
    await second.createExecution("same", baseMeta("store-twin-b"));

    expect(await first.claimDue("t1", 60_000)).toBe("same");
    expect(await second.claimDue("t2", 60_000)).toBe("same");
    expect(await harness.leaseOwner("store-twin-a", "same")).toBe("t1");
    expect(await harness.leaseOwner("store-twin-b", "same")).toBe("t2");

    await first.commit({
      executionId: "same",
      leaseToken: "t1",
      events: [{ type: "WorkflowFailed", error: "boom", timestamp: 2 }],
      fields: { status: "failed", error: "boom", failedAt: "2" },
      retention: { ttlMs: 0, trackedAt: 1 },
    });
    await first.trimTerminal(0);

    expect(await first.getMeta("same")).toBeNull();

    const storedMeta = await second.getMeta("same");

    expect(storedMeta?.status).toBe("pending");
    expect(await second.loadHistory("same")).toHaveLength(1);

    const cancelResult = await second.requestCancel("same");

    expect(cancelResult?.accepted).toBe(true);
    expect(await first.requestCancel("same")).toBeNull();
  });

  test("getMeta returns null when the execution is missing", async () => {
    const store = harness.createStore().open("store-missing");

    expect(await store.getMeta("missing")).toBeNull();
  });

  test("getMeta wraps store read failures", async () => {
    const store = harness.createStore().open("store-meta-fail");

    harness.failNext("getMeta");

    await expect(store.getMeta("exec-x")).rejects.toMatchObject({
      name: "WorkflowStoreError",
      message: expect.stringMatching(/^Unable to read meta for exec-x/),
    });
  });

  test("loadHistory wraps store read failures", async () => {
    const store = harness.createStore().open("store-history-fail");

    harness.failNext("loadHistory");

    await expect(store.loadHistory("exec-y")).rejects.toMatchObject({
      name: "WorkflowStoreError",
      message: expect.stringMatching(/^Unable to load history for exec-y/),
    });
  });

  test("resumeExecution persists retained keys and leaves the terminal zset", async () => {
    const name = "store-persist";
    const store = harness.createStore().open(name);
    const executionId = "exec-persist";

    await createFailed(store, name, executionId, {
      ttlMs: 60_000,
      trackedAt: 2,
    });

    expect(await harness.retainedMs(name, executionId)).toBeGreaterThan(0);

    await store.resumeExecution(executionId);

    expect(await harness.retainedMs(name, executionId)).toBe(RETAINED_FOREVER);
    expect(await harness.terminalIds(name)).toEqual([]);
  });

  test("terminal commit without ttl keeps keys and leaves the due set", async () => {
    const name = "store-retain-none";
    const store = harness.createStore().open(name);
    const executionId = "exec-keep";

    await store.createExecution(executionId, baseMeta(name));
    await commitFailed(store, executionId, { trackedAt: 1 });

    expect(await harness.retainedMs(name, executionId)).toBe(RETAINED_FOREVER);
    expect(await store.getMeta(executionId)).not.toBeNull();
    expect(await harness.dueIds(name)).toEqual([]);
  });

  test("trimTerminal unlinks oldest executions over max", async () => {
    const name = "store-trim";
    const store = harness.createStore().open(name);

    await createFailed(store, name, "old", { trackedAt: 1 });
    await createFailed(store, name, "mid", { trackedAt: 2 });
    await createFailed(store, name, "new", { trackedAt: 3 });
    await store.trimTerminal(2);

    expect(await store.getMeta("old")).toBeNull();
    expect(await store.loadHistory("old")).toEqual([]);
    expect(await store.getMeta("mid")).not.toBeNull();
    expect(await store.getMeta("new")).not.toBeNull();
  });

  test("terminal commit with ttl 0 unlinks keys so resume finds nothing", async () => {
    const name = "store-retain-zero";
    const store = harness.createStore().open(name);
    const executionId = "exec-gone";

    await store.createExecution(executionId, baseMeta(name));
    await store.claimDue("owner", 60_000);

    expect(
      await store.commit({
        executionId,
        leaseToken: "owner",
        events: [{ type: "WorkflowFailed", error: "boom", timestamp: 2 }],
        fields: { status: "failed", error: "boom", failedAt: "2" },
        retention: { ttlMs: 0 },
      }),
    ).toEqual({ committed: true, cancelRequested: false });

    expect(await store.getMeta(executionId)).toBeNull();
    expect(await store.loadHistory(executionId)).toEqual([]);
    expect(await harness.leaseOwner(name, executionId)).toBeNull();
    expect(await harness.dueIds(name)).toEqual([]);
    expect(await store.resumeExecution(executionId)).toBeNull();
    expect(await store.getMeta(executionId)).toBeNull();
  });

  test("concurrent terminal commits and trims leave exactly the newest max", async () => {
    const stores = (name: string) =>
      [1, 2, 3].map(() => harness.createStore().open(name));

    for (let round = 0; round < 5; round++) {
      const name = `store-trim-concurrent-${round}`;
      const [first, ...rest] = stores(name);
      const ids = Array.from({ length: 12 }, (_, index) => `e${index + 10}`);
      const tokens = new Map<string, string>();

      for (const id of ids) {
        await first?.createExecution(id, baseMeta(name));
      }

      for (const index of ids.keys()) {
        const claimed = await first?.claimDue(`t${index}`, 60_000);

        tokens.set(claimed ?? "", `t${index}`);
      }

      const replicas = [first, ...rest];

      await Promise.all(
        ids.map(async (id, index) => {
          const store = replicas[index % replicas.length];

          await store?.commit({
            executionId: id,
            leaseToken: tokens.get(id) ?? "",
            events: [{ type: "WorkflowFailed", error: "boom", timestamp: 2 }],
            fields: { status: "failed", error: "boom", failedAt: "2" },
            retention: { ttlMs: 60_000, trackedAt: index + 1 },
          });
          await store?.trimTerminal(4);
        }),
      );

      expect(await harness.terminalIds(name)).toEqual(ids.slice(-4));

      for (const id of ids.slice(0, -4)) {
        expect(await first?.getMeta(id)).toBeNull();
        expect(await first?.loadHistory(id)).toEqual([]);
      }
    }
  });

  test("concurrent trims to one leave only the newest of many terminal executions", async () => {
    const name = "store-trim-many";
    const store = harness.createStore().open(name);
    const ids = Array.from({ length: 40 }, (_, index) => `m${index + 100}`);

    for (const [index, id] of ids.entries()) {
      await createFailed(store, name, id, { trackedAt: index + 1 });
    }

    const replicas = [1, 2, 3, 4, 5].map(() =>
      harness.createStore().open(name),
    );

    await Promise.all(replicas.map((replica) => replica.trimTerminal(1)));

    expect(await harness.terminalIds(name)).toEqual(ids.slice(-1));

    for (const id of ids.slice(0, -1)) {
      expect(await store.getMeta(id)).toBeNull();
      expect(await store.loadHistory(id)).toEqual([]);
    }

    expect(await store.getMeta(ids.at(-1) ?? "")).not.toBeNull();
  });

  test("trim drops an already expired oldest execution and keeps the live ones", async () => {
    const name = "store-trim-expired";
    const store = harness.createStore().open(name);

    await createFailed(store, name, "a", { ttlMs: 60_000, trackedAt: 1 });
    await createFailed(store, name, "b", { ttlMs: 60_000, trackedAt: 2 });
    await createFailed(store, name, "c", { ttlMs: 60_000, trackedAt: 3 });
    await harness.expireNow(name, "a");
    await store.trimTerminal(2);

    expect(await store.getMeta("b")).not.toBeNull();
    expect(await store.getMeta("c")).not.toBeNull();
    expect(await harness.terminalIds(name)).toEqual(["b", "c"]);
  });

  test("trim keeps an execution resumed right before the trim write", async () => {
    const name = "store-trim-race";
    const store = harness.createStore().open(name);

    await createFailed(store, name, "old", { trackedAt: 1 });
    await createFailed(store, name, "newer", { trackedAt: 2 });

    // Assigned in the hook, which narrowing does not see.
    let resumed = null as string | null;

    harness.intercept("trimTerminal", async () => {
      if (resumed !== null) return;

      resumed = await store.resumeExecution("old");
    });

    await store.trimTerminal(1);

    expect(resumed).toBe("resumed");

    const storedMeta = await store.getMeta("old");

    expect(storedMeta?.status).toBe("pending");
    expect(parse(await store.loadHistory("old")).at(-1)?.type).toBe(
      "WorkflowResumed",
    );
    expect(await store.getMeta("newer")).not.toBeNull();
  });
});
