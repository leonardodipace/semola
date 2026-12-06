import { fromBunSql } from "../orm/client/bun-sql.js";
import type { SqlClient, SqlTransaction } from "../orm/client/types.js";
import { WorkflowEngine } from "./engine.js";
import { postgresStore } from "./postgres.js";
import {
  ACQUIRE_CAPACITY,
  CANCEL_EXECUTION,
  CLAIM_DUE,
  COMMIT,
  CREATE_EXECUTION,
  EXTEND_LEASE,
  keys,
  RELEASE_LEASE,
  RESUME_EXECUTION,
  redisStore,
  TRIM_TERMINAL,
} from "./redis.js";
import { SpecExecutionStore } from "./store.js";
import type {
  CommitInput,
  ExecutionStore,
  ReleaseLeaseInput,
  WorkflowStore,
} from "./types.js";

export const SEMOLA_REDIS_URL = process.env.SEMOLA_REDIS_URL;
export const SEMOLA_POSTGRES_URL = process.env.SEMOLA_POSTGRES_URL;

// retainedMs results, matching what Redis PTTL replies.
export const RETENTION_GONE = -2;
export const RETAINED_FOREVER = -1;

export type StoreCall = keyof ExecutionStore;

type Hook = () => void | Promise<void>;

type Interceptor = { call: StoreCall; hook: Hook; once: boolean };

export type StoreHarness = {
  kind: "redis" | "postgres";
  createStore: () => WorkflowStore;
  reset: () => Promise<void>;
  close: () => Promise<void>;
  intercept: (call: StoreCall, hook: Hook) => void;
  failNext: (call: StoreCall) => void;
  expireLeases: () => Promise<void>;
  expireLease: (name: string, executionId: string) => Promise<void>;
  heldLeases: () => Promise<string[]>;
  leaseOwner: (name: string, executionId: string) => Promise<string | null>;
  takeLease: (
    name: string,
    executionId: string,
    token: string,
    ttlMs: number,
  ) => Promise<void>;
  // Due execution ids with a due time in [from, to], earliest first.
  dueIds: (name: string, from?: number, to?: number) => Promise<string[]>;
  dueAt: (name: string, executionId: string) => Promise<number | null>;
  setDueAt: (name: string, executionId: string, at: number) => Promise<void>;
  // Holders of a capacity key whose slot expires at or after `from`.
  slotHolders: (name: string, key: string, from?: number) => Promise<string[]>;
  setMeta: (
    name: string,
    executionId: string,
    fields: Record<string, string>,
  ) => Promise<void>;
  deleteMetaField: (
    name: string,
    executionId: string,
    field: string,
  ) => Promise<void>;
  rewriteHistory: (
    name: string,
    executionId: string,
    events: string[],
  ) => Promise<void>;
  // RETENTION_GONE, RETAINED_FOREVER, or the ms left.
  retainedMs: (name: string, executionId: string) => Promise<number>;
  expireNow: (name: string, executionId: string) => Promise<void>;
  // Terminal ids retentionMax tracks, oldest first.
  terminalIds: (name: string) => Promise<string[]>;
};

const restores: (() => void)[] = [];

const patchStores = <TMethod extends "commit" | "releaseLease">(
  method: TMethod,
  hook: (input: Parameters<ExecutionStore[TMethod]>[0]) => void | Promise<void>,
) => {
  const original = SpecExecutionStore.prototype[method] as (
    this: ExecutionStore,
    input: Parameters<ExecutionStore[TMethod]>[0],
  ) => Promise<unknown>;

  SpecExecutionStore.prototype[method] = async function (
    this: ExecutionStore,
    input: never,
  ) {
    await hook(input);
    return original.call(this, input);
  } as never;

  restores.push(() => {
    SpecExecutionStore.prototype[method] = original as never;
  });
};

export const beforeCommit = (
  hook: (input: CommitInput) => void | Promise<void>,
) => patchStores("commit", hook);

// A throwing hook leaves the store as a worker crashing right before the release would.
export const beforeReleaseLease = (
  hook: (input: ReleaseLeaseInput) => void | Promise<void>,
) => patchStores("releaseLease", hook);

const restorePatches = () => {
  for (const restore of restores.splice(0).reverse()) restore();
};

// Engines a failed test never stopped would keep polling into later tests.
const engines = new Set<WorkflowEngine<never, never>>();
const startEngine = WorkflowEngine.prototype.start;

WorkflowEngine.prototype.start = function (this: WorkflowEngine<never, never>) {
  engines.add(this);
  startEngine.call(this);
};

// Not awaited: a run a test left blocked would hold the hook open.
const stopEngines = () => {
  for (const engine of engines) void engine.stop();

  engines.clear();
};

export const eventTypes = async (
  store: WorkflowStore,
  name: string,
  executionId: string,
) => {
  const rows = await store.open(name).loadHistory(executionId);

  return rows.map((raw) => (JSON.parse(raw) as { type: string }).type);
};

const interceptors = () => {
  const list: Interceptor[] = [];

  const run = async (matches: (call: StoreCall) => boolean) => {
    for (const interceptor of [...list]) {
      if (!matches(interceptor.call)) continue;

      if (interceptor.once) list.splice(list.indexOf(interceptor), 1);

      await interceptor.hook();
    }
  };

  const intercept = (call: StoreCall, hook: Hook) => {
    list.push({ call, hook, once: false });
  };

  const failNext = (call: StoreCall) => {
    const hook = () => {
      throw new Error(`store ${call} failed`);
    };

    list.push({ call, hook, once: true });
  };

  const clear = () => {
    stopEngines();
    restorePatches();
    list.splice(0);
  };

  return { run, intercept, failNext, clear };
};

const scriptCalls: [string, StoreCall][] = [
  [CREATE_EXECUTION, "createExecution"],
  [COMMIT, "commit"],
  [CANCEL_EXECUTION, "requestCancel"],
  [RESUME_EXECUTION, "resumeExecution"],
  [TRIM_TERMINAL, "trimTerminal"],
  [CLAIM_DUE, "claimDue"],
  [EXTEND_LEASE, "extendLease"],
  [RELEASE_LEASE, "releaseLease"],
  [ACQUIRE_CAPACITY, "acquireCapacity"],
];

const redisCallOf = (command: string, args: string[]): StoreCall | null => {
  if (command === "LRANGE") return "loadHistory";
  if (command !== "EVAL") return null;

  const [script = ""] = args;

  if (script.includes("HGETALL")) return "getMeta";

  return scriptCalls.find(([text]) => text === script)?.[1] ?? null;
};

const redisScore = (value: number) => {
  if (value === Infinity) return "+inf";
  if (value === -Infinity) return "-inf";

  return String(value);
};

const redisHarness = (url: string): StoreHarness => {
  const clients: Bun.RedisClient[] = [];
  const hooks = interceptors();
  const admin = () => {
    const redis = new Bun.RedisClient(url);

    clients.push(redis);
    return redis;
  };

  const createStore = () => {
    const redis = admin();

    return redisStore({
      send: async (command, args) => {
        const call = redisCallOf(command, args);

        await hooks.run((target) => target === call);

        return redis.send(command, args);
      },
    });
  };

  const leaseKeys = async () => {
    const redis = admin();
    const found: string[] = [];
    let cursor = "0";

    do {
      const [next, batch] = await redis.scan(cursor, "MATCH", "*:lease:*");

      found.push(...batch);
      cursor = next;
    } while (cursor !== "0");

    return found;
  };

  const idOf = (key: string) => key.slice(key.lastIndexOf(":") + 1);

  return {
    kind: "redis",
    createStore,
    reset: async () => {
      await admin().send("FLUSHDB", []);
    },
    close: async () => {
      hooks.clear();

      for (const redis of clients.splice(0)) redis.close();
    },
    intercept: hooks.intercept,
    failNext: hooks.failNext,
    expireLeases: async () => {
      const redis = admin();

      for (const key of await leaseKeys()) await redis.del(key);
    },
    expireLease: async (name, executionId) => {
      await admin().del(keys.lease(name, executionId));
    },
    heldLeases: async () => {
      const heldKeys = await leaseKeys();

      return heldKeys.map(idOf);
    },
    leaseOwner: (name, executionId) =>
      admin().get(keys.lease(name, executionId)),
    takeLease: async (name, executionId, token, ttlMs) => {
      await admin().send("SET", [
        keys.lease(name, executionId),
        token,
        "PX",
        String(ttlMs),
      ]);
    },
    dueIds: (name, from = -Infinity, to = Infinity) =>
      admin().zrangebyscore(keys.due(name), redisScore(from), redisScore(to)),
    dueAt: async (name, executionId) => {
      const score = await admin().zscore(keys.due(name), executionId);

      if (score === null) return null;

      return Number(score);
    },
    setDueAt: async (name, executionId, at) => {
      await admin().zadd(keys.due(name), at, executionId);
    },
    slotHolders: (name, key, from = -Infinity) =>
      admin().zrangebyscore(keys.capacity(name, key), redisScore(from), "+inf"),
    setMeta: async (name, executionId, fields) => {
      await admin().hset(keys.meta(name, executionId), fields);
    },
    deleteMetaField: async (name, executionId, field) => {
      await admin().send("HDEL", [keys.meta(name, executionId), field]);
    },
    rewriteHistory: async (name, executionId, events) => {
      const redis = admin();
      const key = keys.history(name, executionId);

      await redis.del(key);

      for (const event of events) await redis.rpush(key, event);
    },
    retainedMs: (name, executionId) =>
      admin().pttl(keys.meta(name, executionId)),
    expireNow: async (name, executionId) => {
      const redis = admin();

      await redis.pexpire(keys.meta(name, executionId), 1);
      await redis.pexpire(keys.history(name, executionId), 1);
      await Bun.sleep(2);
    },
    terminalIds: async (name) => {
      const reply = await admin().send("ZRANGE", [
        keys.terminal(name),
        "0",
        "-1",
      ]);

      return reply as string[];
    },
  };
};

const EXECUTIONS = "semola_workflow_executions";
const HISTORY = "semola_workflow_history";
const DB_NOW = "(extract(epoch from clock_timestamp()) * 1000)::bigint";
const COLUMNS: Record<string, string> = {
  status: "status",
  partitionKey: "partition_key",
  createdAt: "created_at",
};

// A distinctive fragment of each statement the Postgres store sends.
const postgresCalls: [string, StoreCall][] = [
  ["WITH created AS", "createExecution"],
  ["AS cancel_requested_at", "commit"],
  ["AS accepted", "requestCancel"],
  ["AS unwound_at", "resumeExecution"],
  ["OFFSET $2", "trimTerminal"],
  ["SKIP LOCKED", "claimDue"],
  ["GREATEST(", "extendLease"],
  ["- 'leaseToken' - 'leaseExpiresAt'", "releaseLease"],
  ["pg_advisory_xact_lock(hashtext($1)", "acquireCapacity"],
  ["'{leaseToken", "getMeta"],
  ["SELECT event FROM", "loadHistory"],
];

const postgresCallOf = (text: string) =>
  postgresCalls.find(([fragment]) => text.includes(fragment))?.[1] ?? null;

const postgresHarness = (url: string): StoreHarness => {
  const hooks = interceptors();
  // One shared pool: a pool per store runs Postgres out of connections.
  const admin = fromBunSql(new Bun.SQL(url, { adapter: "postgres" }));
  const query = (text: string, params: unknown[] = []) =>
    admin.unsafe(text, params);

  const intercepted =
    (executor: SqlClient | SqlTransaction) =>
    async (text: string, params?: unknown[]) => {
      const call = postgresCallOf(text);

      await hooks.run((target) => target === call);

      return executor.unsafe(text, params);
    };

  const createStore = () => {
    const client: SqlClient = {
      ...admin,
      unsafe: intercepted(admin),
      begin: (fn) =>
        admin.begin((tx) => fn({ ...tx, unsafe: intercepted(tx) })),
    };

    return postgresStore(client);
  };

  const ids = async (text: string, params: unknown[]) => {
    const rows = await query(text, params);

    return rows.map((row) => String(row.execution_id));
  };

  const updateData = (
    name: string,
    executionId: string,
    expression: string,
    params: unknown[] = [],
  ) =>
    query(
      `UPDATE ${EXECUTIONS} SET data = ${expression} WHERE workflow_name = $1 AND execution_id = $2`,
      [name, executionId, ...params],
    );

  return {
    kind: "postgres",
    createStore,
    reset: async () => {
      // Creates the tables on a fresh database before emptying them.
      await createStore().list({ limit: 1 });
      await query(`TRUNCATE ${EXECUTIONS}, ${HISTORY}`);
    },
    close: async () => hooks.clear(),
    intercept: hooks.intercept,
    failNext: hooks.failNext,
    expireLeases: async () => {
      await query(
        `UPDATE ${EXECUTIONS} SET data = data - 'leaseToken' - 'leaseExpiresAt'`,
      );
    },
    expireLease: async (name, executionId) => {
      await updateData(
        name,
        executionId,
        "data - 'leaseToken' - 'leaseExpiresAt'",
      );
    },
    heldLeases: () =>
      ids(
        `SELECT execution_id FROM ${EXECUTIONS} WHERE (data->>'leaseExpiresAt')::bigint > ${DB_NOW}`,
        [],
      ),
    leaseOwner: async (name, executionId) => {
      const [row] = await query(
        `SELECT data->>'leaseToken' AS token FROM ${EXECUTIONS}
        WHERE workflow_name = $1 AND execution_id = $2
          AND (data->>'leaseExpiresAt')::bigint > ${DB_NOW}`,
        [name, executionId],
      );

      if (!row) return null;

      return String(row.token);
    },
    takeLease: async (name, executionId, token, ttlMs) => {
      await updateData(
        name,
        executionId,
        `data || jsonb_build_object('leaseToken', $3::text, 'leaseExpiresAt', ${DB_NOW} + $4::bigint)`,
        [token, ttlMs],
      );
    },
    dueIds: (name, from = -Infinity, to = Infinity) =>
      ids(
        `SELECT execution_id FROM ${EXECUTIONS}
        WHERE workflow_name = $1 AND due_at >= $2::float8 AND due_at <= $3::float8
        ORDER BY due_at, execution_id`,
        [name, String(from), String(to)],
      ),
    dueAt: async (name, executionId) => {
      const [row] = await query(
        `SELECT due_at FROM ${EXECUTIONS} WHERE workflow_name = $1 AND execution_id = $2`,
        [name, executionId],
      );

      if (!row) return null;
      if (row.due_at === null) return null;

      return Number(row.due_at);
    },
    setDueAt: async (name, executionId, at) => {
      await query(
        `UPDATE ${EXECUTIONS} SET due_at = $3::bigint WHERE workflow_name = $1 AND execution_id = $2`,
        [name, executionId, at],
      );
    },
    slotHolders: (name, key, from = -Infinity) =>
      ids(
        `SELECT execution_id FROM ${EXECUTIONS}
        WHERE workflow_name = $1 AND due_at IS NOT NULL AND data->>'slotKey' = $2
          AND (data->>'slotExpiresAt')::bigint >= $3::float8
        ORDER BY (data->>'slotExpiresAt')::bigint, execution_id`,
        [name, key, String(from)],
      ),
    setMeta: async (name, executionId, fields) => {
      const data: Record<string, string> = {};

      for (const [field, value] of Object.entries(fields)) {
        const column = COLUMNS[field];

        if (!column) {
          data[field] = value;
          continue;
        }

        await query(
          `UPDATE ${EXECUTIONS} SET ${column} = $3 WHERE workflow_name = $1 AND execution_id = $2`,
          [name, executionId, value],
        );
      }

      await updateData(name, executionId, "data || $3::text::jsonb", [
        JSON.stringify(data),
      ]);
    },
    deleteMetaField: async (name, executionId, field) => {
      await updateData(name, executionId, "data - $3::text", [field]);
    },
    rewriteHistory: async (name, executionId, events) => {
      await query(
        `DELETE FROM ${HISTORY} WHERE workflow_name = $1 AND execution_id = $2`,
        [name, executionId],
      );

      for (const event of events) {
        await query(
          `INSERT INTO ${HISTORY} (workflow_name, execution_id, event) VALUES ($1, $2, $3)`,
          [name, executionId, event],
        );
      }
    },
    retainedMs: async (name, executionId) => {
      const [row] = await query(
        `SELECT expires_at - ${DB_NOW} AS left_ms FROM ${EXECUTIONS}
        WHERE workflow_name = $1 AND execution_id = $2`,
        [name, executionId],
      );

      if (!row) return RETENTION_GONE;
      if (row.left_ms === null) return RETAINED_FOREVER;

      const left = Number(row.left_ms);

      if (left <= 0) return RETENTION_GONE;

      return left;
    },
    expireNow: async (name, executionId) => {
      await query(
        `UPDATE ${EXECUTIONS} SET expires_at = ${DB_NOW} WHERE workflow_name = $1 AND execution_id = $2`,
        [name, executionId],
      );
    },
    terminalIds: (name) =>
      ids(
        `SELECT execution_id FROM ${EXECUTIONS}
        WHERE workflow_name = $1 AND data->>'terminalAt' IS NOT NULL
        ORDER BY (data->>'terminalAt')::bigint, execution_id`,
        [name],
      ),
  };
};

// One harness per store whose URL is set; CI sets both.
export const storeHarnesses = () => {
  const harnesses: StoreHarness[] = [];

  if (SEMOLA_REDIS_URL) harnesses.push(redisHarness(SEMOLA_REDIS_URL));
  if (SEMOLA_POSTGRES_URL) {
    harnesses.push(postgresHarness(SEMOLA_POSTGRES_URL));
  }

  return harnesses;
};
