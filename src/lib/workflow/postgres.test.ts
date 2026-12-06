import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import pg from "pg";
import postgres from "postgres";
import { fromBunSql } from "../orm/client/bun-sql.js";
import type { SqlClient } from "../orm/client/types.js";
import { fromPg, fromPostgresJs } from "../orm/index.js";
import {
  cancelWorkflow,
  defineWorkflow,
  getWorkflow,
  listWorkflows,
  NotFoundError,
  WorkflowStoreError,
} from "./index.js";
import { SEMOLA_POSTGRES_URL } from "./integration-helpers.js";
import { postgresStore, SCHEMA_MIGRATIONS } from "./postgres.js";
import type { WorkflowMeta } from "./types.js";

const TABLES =
  "semola_workflow_history, semola_workflow_executions, semola_workflow_migrations";

describe("postgresStore client", () => {
  test("rejects a SQLite client", () => {
    expect(() => postgresStore(new Bun.SQL(":memory:"))).toThrow(
      new WorkflowStoreError(
        "postgresStore needs a Postgres client, got sqlite",
      ),
    );
  });

  test("rejects a client that is not wrapped for semola", () => {
    const pool = { query: async () => ({ rows: [] }) };

    expect(() => postgresStore(pool as never)).toThrow(WorkflowStoreError);
    expect(() => postgresStore(pool as never)).toThrow("wrapped with fromPg");
  });
});

describe.skipIf(!SEMOLA_POSTGRES_URL)("postgresStore", () => {
  const url = SEMOLA_POSTGRES_URL ?? "";
  const admin = new Bun.SQL(url, { adapter: "postgres" });
  const stops: (() => Promise<void>)[] = [];

  beforeEach(async () => {
    await admin.unsafe(`DROP TABLE IF EXISTS ${TABLES}`);
  });

  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
  });

  const drivers = [
    {
      name: "Bun.SQL",
      client: () => new Bun.SQL(url, { adapter: "postgres" }),
    },
    {
      name: "pg",
      client: () => fromPg(new pg.Pool({ connectionString: url })),
    },
    {
      name: "postgres.js",
      client: () => fromPostgresJs(postgres(url, { onnotice: () => {} })),
    },
  ];

  for (const driver of drivers) {
    test(`runs a workflow on ${driver.name}`, async () => {
      const client = driver.client();
      const wf = defineWorkflow<{ n: number }, number>({
        name: `pg-driver-${driver.name}`,
        store: postgresStore(client),
        pollInterval: 5,
        handler: async ({ input, step, sleep }) => {
          const doubled = await step("double", () => input.n * 2);

          // Fractional, as a backoff or computed delay can be.
          await sleep(200.5);

          return doubled;
        },
      });

      stops.push(async () => {
        await wf.stop();
        await client.close();
      });

      // Under the 1 s retry a rejected commit would fall back to.
      const run = await wf.startSync({ n: 21 }, { timeoutMs: 900 });

      expect(run.status).toBe("completed");
      expect(run.result).toBe(42);
    });
  }

  for (const driver of drivers) {
    test(`reads, cancels and lists on ${driver.name}`, async () => {
      const client = driver.client();
      const name = `pg-ops-${driver.name}`;
      const store = postgresStore(client);
      const wf = defineWorkflow<{ n: number }, number>({
        name,
        store,
        pollInterval: 5,
        lockTTL: 300,
        retries: 0,
        partitionBy: () => "tenant",
        concurrency: 1,
        handler: async ({ input, sleep }) => {
          await sleep(60_000);

          return input.n;
        },
      });

      stops.push(async () => {
        await wf.stop();
        await client.close();
      });

      const { executionId } = await wf.start({ n: 1 }, { executionId: "a" });
      const before = Date.now();

      await wf.start({ n: 2 }, { executionId: "b", partitionKey: "other" });

      const listed = await listWorkflows(store, { name, limit: 5 });

      expect(listed.map((item) => item.id)).toEqual(["b", "a"]);
      expect(typeof listed[0]?.createdAt).toBe("number");
      expect(typeof listed[0]?.updatedAt).toBe("number");
      const recent = await listWorkflows(store, {
        createdAfter: before - 10_000,
      });
      const others = await listWorkflows(store, { partitionKey: "other" });

      expect(recent.length).toBe(2);
      expect(others.map((item) => item.id)).toEqual(["b"]);

      const cancelled = await cancelWorkflow(store, { name, executionId });

      expect(typeof cancelled.createdAt).toBe("number");
      expect(typeof cancelled.updatedAt).toBe("number");

      let done = await wf.get(executionId);

      for (let tries = 0; tries < 200 && done.status !== "cancelled"; tries++) {
        await Bun.sleep(10);
        done = await wf.get(executionId);
      }

      expect(done.status).toBe("cancelled");
      expect(typeof done.createdAt).toBe("number");
      expect(typeof done.cancelledAt).toBe("number");
    });
  }

  test("listWorkflows wraps a query failure with its cause", async () => {
    const real = fromBunSql(new Bun.SQL(url, { adapter: "postgres" }));
    let failing = false;
    const client: SqlClient = {
      ...real,
      unsafe: async (text, params) => {
        if (failing) throw new Error("connection lost");

        return real.unsafe(text, params);
      },
    };
    const store = postgresStore(client);

    stops.push(() => real.close());
    await listWorkflows(store);
    failing = true;

    await expect(listWorkflows(store, { name: "x" })).rejects.toThrow(
      new WorkflowStoreError(
        "Unable to list workflow executions: connection lost",
      ),
    );
  });

  test("start in a caller transaction exists only once that transaction commits", async () => {
    const store = postgresStore(admin);
    const name = "pg-tx-start";
    const wf = defineWorkflow<{ id: string }, string>({
      name,
      store,
      pollInterval: 5,
      handler: async ({ input }) => input.id,
    });

    stops.push(() => wf.stop());

    await expect(
      admin.begin(async (tx) => {
        await wf.start({ id: "a" }, { executionId: "rolled", transaction: tx });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");

    await admin.begin(async (tx) => {
      await wf.start(
        { id: "b" },
        { executionId: "committed", transaction: tx },
      );

      await expect(
        getWorkflow(store, { name, executionId: "committed" }),
      ).rejects.toThrow(NotFoundError);
    });

    await expect(
      getWorkflow(store, { name, executionId: "rolled" }),
    ).rejects.toThrow(NotFoundError);

    const done = await wf.startSync({ id: "b" }, { executionId: "committed" });

    expect(done.result).toBe("b");
  });

  test("a duplicate start inside a caller transaction leaves the transaction usable", async () => {
    const store = postgresStore(admin);
    const wf = defineWorkflow<{ id: string }, string>({
      name: "pg-tx-duplicate",
      store,
      pollInterval: 60_000,
      handler: async ({ input }) => input.id,
    });

    stops.push(() => wf.stop());

    await wf.start({ id: "a" }, { executionId: "dup" });

    const rows = await admin.begin(async (tx) => {
      await expect(
        wf.start({ id: "a" }, { executionId: "dup", transaction: tx }),
      ).rejects.toThrow("Workflow execution dup already exists");

      return tx.unsafe("SELECT 1 AS ok");
    });

    expect(rows).toEqual([{ ok: 1 }]);
  });

  test("creates the tables once when separate clients start together", async () => {
    const clients = [1, 2, 3, 4].map(
      () => new Bun.SQL(url, { adapter: "postgres" }),
    );

    stops.push(async () => {
      for (const client of clients) await client.close();
    });

    await Promise.all(
      clients.map((client) =>
        postgresStore(client).open("pg-first").loadHistory("x"),
      ),
    );

    const versions = await admin.unsafe(
      "SELECT version FROM semola_workflow_migrations",
    );

    expect(versions).toHaveLength(SCHEMA_MIGRATIONS.length);
  });

  test("a failed table setup is retried on the next call", async () => {
    const real = new Bun.SQL(url, { adapter: "postgres" });
    let failures = 1;
    const client = {
      adapter: "postgres" as const,
      unsafe: (text: string, params?: unknown[]) => real.unsafe(text, params),
      begin: (fn: never) => {
        if (failures > 0) {
          failures--;
          throw new Error("connection reset");
        }

        return real.begin(fn);
      },
      close: () => real.close(),
    };

    stops.push(() => real.close());

    const store = postgresStore(client as never);

    await expect(store.list()).rejects.toThrow(
      "Unable to prepare workflow store",
    );
    expect(await store.list()).toEqual([]);
  });

  test("a failing migration rolls back and leaves no half-built schema", async () => {
    await admin.unsafe("CREATE TABLE semola_workflow_history (x int)");

    const store = postgresStore(admin);

    await expect(store.list()).rejects.toThrow(WorkflowStoreError);

    const tables = await admin.unsafe(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_name LIKE 'semola_workflow_%' ORDER BY table_name",
    );

    expect(tables.map((row: { name: string }) => row.name)).toEqual([
      "semola_workflow_history",
    ]);
  });

  const metaFor = (name: string) =>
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

  // Fails mid-transaction, after earlier statements in it already ran.
  const failingClient = (fragment: string) => {
    const sql = fromBunSql(admin);
    const state = { armed: false };
    const client: SqlClient = {
      ...sql,
      begin: (fn) =>
        sql.begin((tx) =>
          fn({
            ...tx,
            unsafe: async (text, params) => {
              if (state.armed && text.includes(fragment)) {
                state.armed = false;
                throw new Error("connection lost");
              }

              return tx.unsafe(text, params);
            },
          }),
        ),
    };

    return { client, state };
  };

  const openTransactions = async () => {
    const rows = await admin.unsafe(
      "SELECT count(*)::int AS open FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'",
    );

    return rows[0]?.open;
  };

  test("a commit whose history write fails writes nothing and leaves no open transaction", async () => {
    const name = "pg-mid-commit";
    const { client, state } = failingClient(
      "INSERT INTO semola_workflow_history",
    );
    const store = postgresStore(client).open(name);

    await store.createExecution("e1", metaFor(name));
    await store.claimDue("owner", 60_000);

    state.armed = true;

    await expect(
      store.commit({
        executionId: "e1",
        leaseToken: "owner",
        events: [{ type: "WorkflowCompleted", result: '"x"', timestamp: 2 }],
        fields: { status: "completed", result: '"x"' },
        retention: { ttlMs: 60_000, trackedAt: 2 },
      }),
    ).rejects.toThrow("Unable to commit e1: connection lost");

    const [row] = await admin.unsafe(
      "SELECT status, due_at, expires_at, data->>'terminalAt' AS tracked FROM semola_workflow_executions WHERE workflow_name = $1",
      [name],
    );

    expect(row.status).toBe("pending");
    expect(row.due_at).not.toBeNull();
    expect(row.expires_at).toBeNull();
    expect(row.tracked).toBeNull();
    expect(await store.loadHistory("e1")).toHaveLength(1);
    expect(await openTransactions()).toBe(0);

    const retried = await store.commit({
      executionId: "e1",
      leaseToken: "owner",
      events: [{ type: "WorkflowCompleted", result: '"x"', timestamp: 2 }],
      fields: { status: "completed", result: '"x"' },
      retention: { ttlMs: 60_000, trackedAt: 2 },
    });

    expect(retried).toEqual({ committed: true, cancelRequested: false });

    const meta = await store.getMeta("e1");

    expect(meta?.status).toBe("completed");
  });

  test("a resume whose history write fails stays failed and can be retried", async () => {
    const name = "pg-mid-resume";
    const { client, state } = failingClient(
      "INSERT INTO semola_workflow_history",
    );
    const store = postgresStore(client).open(name);

    await store.createExecution("e1", metaFor(name));
    await store.claimDue("owner", 60_000);
    await store.commit({
      executionId: "e1",
      leaseToken: "owner",
      events: [{ type: "WorkflowFailed", error: "boom", timestamp: 2 }],
      fields: { status: "failed", error: "boom", failedAt: "2" },
      retention: { ttlMs: 60_000, trackedAt: 2 },
    });

    state.armed = true;

    await expect(store.resumeExecution("e1")).rejects.toThrow(
      "Unable to resume execution e1: connection lost",
    );

    const meta = await store.getMeta("e1");

    expect(meta?.status).toBe("failed");
    expect(meta?.error).toBe("boom");
    expect(await store.loadHistory("e1")).toHaveLength(2);
    expect(await openTransactions()).toBe(0);
    expect(await store.resumeExecution("e1")).toBe("resumed");
    expect(await store.loadHistory("e1")).toHaveLength(3);
  });

  test("a capacity grant that fails after taking the key lock releases the lock", async () => {
    const name = "pg-mid-capacity";
    const { client, state } = failingClient("'slotKey', $3::text");
    const store = postgresStore(client).open(name);
    const other = postgresStore(admin).open(name);

    await store.createExecution("e1", metaFor(name));
    await store.createExecution("e2", metaFor(name));

    state.armed = true;

    await expect(store.acquireCapacity("k", "e1", 1, 60_000)).rejects.toThrow(
      "Unable to acquire capacity k: connection lost",
    );
    expect(await openTransactions()).toBe(0);
    expect(await other.acquireCapacity("k", "e2", 1, 60_000)).toBe(true);
    expect(await store.acquireCapacity("k", "e1", 1, 60_000)).toBe(false);
  });

  const twinStart = async (outcome: "rollback" | "commit") => {
    const store = postgresStore(admin);
    const wf = defineWorkflow<{ id: string }, string>({
      name: `pg-tx-twin-${outcome}`,
      store,
      pollInterval: 60_000,
      handler: async ({ input }) => input.id,
    });

    stops.push(() => wf.stop());

    await store.list();

    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = admin.begin(async (tx) => {
      await wf.start({ id: "a" }, { executionId: "twin", transaction: tx });
      await gate;

      if (outcome === "rollback") throw new Error("rollback");
    });
    const second = admin.begin(async (tx) => {
      await Bun.sleep(50);

      return wf.start({ id: "b" }, { executionId: "twin", transaction: tx });
    });

    await Bun.sleep(150);
    release();

    return { store, name: `pg-tx-twin-${outcome}`, first, second };
  };

  test("a start waiting on a twin transaction that rolls back succeeds", async () => {
    const { store, name, first, second } = await twinStart("rollback");

    await expect(first).rejects.toThrow("rollback");
    const secondStarted = await second;

    expect(secondStarted.executionId).toBe("twin");

    const loaded = await getWorkflow(store, { name, executionId: "twin" });

    expect(loaded.input).toEqual({ id: "b" });
  });

  test("a start waiting on a twin transaction that commits is a duplicate", async () => {
    const { first, second } = await twinStart("commit");

    await first;
    await expect(second).rejects.toThrow(
      "Workflow execution twin already exists",
    );
  });

  test("a start reuses the id of an expired execution inside a transaction", async () => {
    const store = postgresStore(admin);
    const name = "pg-tx-expired";
    const wf = defineWorkflow<{ id: string }, string>({
      name,
      store,
      pollInterval: 5,
      retentionTTL: 60_000,
      handler: async ({ input }) => input.id,
    });

    stops.push(() => wf.stop());

    await wf.startSync({ id: "old" }, { executionId: "reuse" });
    await admin.unsafe(
      "UPDATE semola_workflow_executions SET expires_at = 1 WHERE workflow_name = $1",
      [name],
    );

    await admin.begin(async (tx) => {
      await wf.start({ id: "new" }, { executionId: "reuse", transaction: tx });
    });

    const done = await wf.get("reuse");

    expect(done.input).toEqual({ id: "new" });
  });

  test("a start inside a postgres.js transaction commits and rolls back", async () => {
    const client = postgres(url, { onnotice: () => {} });
    const store = postgresStore(fromPostgresJs(client));
    const wf = defineWorkflow<{ id: string }, string>({
      name: "pg-tx-postgresjs",
      store,
      pollInterval: 60_000,
      handler: async ({ input }) => input.id,
    });

    stops.push(async () => {
      await wf.stop();
      await client.end();
    });

    await client
      .begin(async (tx) => {
        await wf.start({ id: "a" }, { executionId: "rolled", transaction: tx });
        throw new Error("rollback");
      })
      .catch(() => {});
    await client.begin(async (tx) => {
      await wf.start({ id: "b" }, { executionId: "kept", transaction: tx });
    });

    await expect(wf.get("rolled")).rejects.toThrow(NotFoundError);

    const kept = await wf.get("kept");

    expect(kept.status).toBe("pending");
  });
});
