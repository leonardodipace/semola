import { readHash } from "../redis/reply.js";
import type { RedisClient } from "../redis/types.js";
import { optionalTimestamp } from "./json.js";
import { createWorkflowStore } from "./store.js";
import type {
  ScanReply,
  StoreCommitInput,
  WorkflowListItem,
  WorkflowListOptions,
  WorkflowMeta,
  WorkflowStatus,
  WorkflowStoreSpec,
} from "./types.js";

// KEYS: due
// ARGV: now, lockTTL, token
// Claims the first due execution whose lease is free: takes the lease and
// pushes its due score out by lockTTL (visibility timeout, so a dead worker's
// execution comes due again). Busy members are pushed to when their lease
// expires; members without meta are dropped. Returns the id or nil.
export const CLAIM_DUE = `
local now = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
-- From KEYS, so a client key prefix (ioredis keyPrefix) applies.
local base = string.match(KEYS[1], '^(.*)due$')

for _, id in ipairs(redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', now, 'LIMIT', 0, 10)) do
  local lease = base .. 'lease:' .. id

  if redis.call('EXISTS', base .. 'meta:' .. id) == 0 then
    redis.call('ZREM', KEYS[1], id)
  elseif redis.call('SET', lease, ARGV[3], 'PX', ttl, 'NX') then
    redis.call('ZADD', KEYS[1], now + ttl, id)
    return id
  else
    local left = redis.call('PTTL', lease)
    if left < 0 then
      left = ttl
    end
    redis.call('ZADD', KEYS[1], now + left, id)
  end
end

return false
`;

// KEYS: capacity
// ARGV: executionId, limit, now, expiry
// Counting semaphore: drops expired holders, then refreshes this execution's
// slot or takes a free one. Returns 1 when admitted, 0 when the key is full.
export const ACQUIRE_CAPACITY = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[3])

if redis.call('ZSCORE', KEYS[1], ARGV[1]) or redis.call('ZCARD', KEYS[1]) < tonumber(ARGV[2]) then
  redis.call('ZADD', KEYS[1], ARGV[4], ARGV[1])
  return 1
end

return 0
`;

// KEYS: lease, due, capacity
// ARGV: token, lockTTL, executionId, now + lockTTL
// Heartbeat: extends the lease, the visibility timeout and the capacity slot
// (if held) together. The slot is never lowered, so a heartbeat landing after
// a wait's commit keeps the slot through the wait.
export const EXTEND_LEASE = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then
  return 0
end

redis.call('PEXPIRE', KEYS[1], ARGV[2])
redis.call('ZADD', KEYS[2], 'XX', ARGV[4], ARGV[3])
redis.call('ZADD', KEYS[3], 'XX', 'GT', ARGV[4], ARGV[3])

return 1
`;

// KEYS: lease, due, capacity
// ARGV: token, executionId, due score, slot expiry
// Releases the lease and lowers (never raises) the due score, so a cancel
// that lowered it after the last commit is kept. A held capacity slot is kept
// until the slot expiry (due + lockTTL), so a sleeping execution keeps it with
// nobody refreshing it.
export const RELEASE_LEASE = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then
  return 0
end

redis.call('DEL', KEYS[1])
redis.call('ZADD', KEYS[2], 'XX', 'LT', ARGV[3], ARGV[2])
redis.call('ZADD', KEYS[3], 'XX', ARGV[4], ARGV[2])

return 1
`;

// KEYS: meta, history, due, terminal
// ARGV: executionId, WorkflowStarted payload, now, meta field/value pairs...
// Creates meta + first history event and makes the execution due now, so it
// is never visible without its WorkflowStarted event. A leftover
// terminal-zset member from an expired execution with the same id is dropped
// so retentionMax trimming cannot unlink the new run.
export const CREATE_EXECUTION = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  return 0
end

redis.call('HSET', KEYS[1], unpack(ARGV, 4))
redis.call('RPUSH', KEYS[2], ARGV[2])
redis.call('ZADD', KEYS[3], ARGV[3], ARGV[1])
redis.call('ZREM', KEYS[4], ARGV[1])

return 1
`;

// KEYS: lease, history, meta, due, terminal, capacity
// ARGV: token, executionId, event count n, due, ttlMs, trackedAt,
//       slot expiry, n event payloads, meta field/value pairs...
// Lease-fenced write of history events + meta fields. due "" leaves the due
// score, a number sets it (and a held slot's expiry, unless slot expiry is
// ""), "done" marks a terminal transition: leave the due set and the
// capacity key and apply retention (ttlMs "" keeps keys, "0" unlinks
// meta/history/lease, otherwise PEXPIREs meta + history; trackedAt "" skips
// the retentionMax zset).
// Returns 0 when the lease is not held, 2 when committed and meta carries a
// cancel request, 1 when committed otherwise.
export const COMMIT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then
  return 0
end

local n = tonumber(ARGV[3])
for i = 8, 7 + n do
  redis.call('RPUSH', KEYS[2], ARGV[i])
end

if #ARGV > 7 + n then
  redis.call('HSET', KEYS[3], unpack(ARGV, 8 + n))
end

local r = 1
local c = redis.call('HGET', KEYS[3], 'cancelRequestedAt')
if c and c ~= '' then
  r = 2
end

if ARGV[4] == '' then
  return r
end

if ARGV[4] ~= 'done' then
  redis.call('ZADD', KEYS[4], 'XX', ARGV[4], ARGV[2])
  if ARGV[7] ~= '' then
    redis.call('ZADD', KEYS[6], 'XX', ARGV[7], ARGV[2])
  end
  return r
end

redis.call('ZREM', KEYS[4], ARGV[2])
redis.call('ZREM', KEYS[6], ARGV[2])

local ttl = tonumber(ARGV[5])
if ttl then
  if ttl <= 0 then
    redis.call('UNLINK', KEYS[3], KEYS[2], KEYS[1])
    redis.call('ZREM', KEYS[5], ARGV[2])
    return r
  end

  redis.call('PEXPIRE', KEYS[3], ARGV[5])
  redis.call('PEXPIRE', KEYS[2], ARGV[5])
end

if ARGV[6] ~= '' then
  redis.call('ZADD', KEYS[5], ARGV[6], ARGV[2])
end

return r
`;

// KEYS: meta, history, due, terminal
// ARGV: executionId, now, WorkflowResumed payload
// Resumes only a failed execution that never started an unwind (`unwoundAt`
// is set in the same commit as CompensationStarted). Clears any cancel
// request that landed before the failure. Returns nil when meta is missing,
// "unwound", the status when it is not "failed", or "resumed".
export const RESUME_EXECUTION = `
local s = redis.call('HGET', KEYS[1], 'status')
if not s then
  return false
end

local u = redis.call('HGET', KEYS[1], 'unwoundAt')
if u and u ~= '' then
  return 'unwound'
end

if s ~= 'failed' then
  return s
end

redis.call('PERSIST', KEYS[1])
redis.call('PERSIST', KEYS[2])
redis.call('ZREM', KEYS[4], ARGV[1])
redis.call('RPUSH', KEYS[2], ARGV[3])
redis.call('HSET', KEYS[1], 'status', 'pending', 'error', '', 'errorName', '', 'failedAt', '', 'cancelRequestedAt', '', 'updatedAt', ARGV[2])
redis.call('ZADD', KEYS[3], ARGV[2], ARGV[1])

return 'resumed'
`;

// KEYS: meta, due
// ARGV: executionId, now
// Records a cancel request on meta and makes the execution due now (only
// ever lowering its score), unless it is already terminal or compensating
// (then nothing is written). Returns nil when meta is missing, else
// {accepted 0|1, status, updatedAt, cancelledAt, createdAt} as read in the
// same script. Keeps the first request time.
export const CANCEL_EXECUTION = `
local s = redis.call('HGET', KEYS[1], 'status')
if not s then
  return false
end

local accepted = 0
if s ~= 'completed' and s ~= 'failed' and s ~= 'cancelled' and s ~= 'compensating' then
  local c = redis.call('HGET', KEYS[1], 'cancelRequestedAt')
  if not c or c == '' then
    redis.call('HSET', KEYS[1], 'cancelRequestedAt', ARGV[2])
  end

  redis.call('ZADD', KEYS[2], 'XX', 'LT', ARGV[2], ARGV[1])
  accepted = 1
end

local m = redis.call('HMGET', KEYS[1], 'updatedAt', 'cancelledAt', 'createdAt')

return {accepted, s, m[1], m[2], m[3]}
`;

// One script, so replicas trimming together never act on a stale count and over-trim.
export const TRIM_TERMINAL = `
local extra = redis.call('ZCARD', KEYS[1]) - tonumber(ARGV[1])
if extra <= 0 then
  return 0
end

-- From KEYS, so a client key prefix (ioredis keyPrefix) applies.
local base = string.match(KEYS[1], '^(.*)terminal$')

for _, id in ipairs(redis.call('ZRANGE', KEYS[1], 0, extra - 1)) do
  redis.call('ZREM', KEYS[1], id)
  redis.call('UNLINK', base .. 'meta:' .. id, base .. 'history:' .. id, base .. 'lease:' .. id)
end

return extra
`;

export const keys = {
  history: (name: string, executionId: string) =>
    `workflow:${name}:history:${executionId}`,
  meta: (name: string, executionId: string) =>
    `workflow:${name}:meta:${executionId}`,
  lease: (name: string, executionId: string) =>
    `workflow:${name}:lease:${executionId}`,
  due: (name: string) => `workflow:${name}:due`,
  terminal: (name: string) => `workflow:${name}:terminal`,
  capacity: (name: string, key: string) => `workflow:${name}:capacity:${key}`,
};

const metaEntries = (fields: Partial<WorkflowMeta>) => {
  const entries: string[] = [];

  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined) continue;

    entries.push(field, value);
  }

  return entries;
};

// SCAN MATCH reads these as a pattern; a workflow name means them literally.
const GLOB_CHARACTERS = /[\\*?[\]]/g;

const toFilter = <T extends string>(value: T | T[] | undefined) => {
  if (value === undefined) return null;

  if (Array.isArray(value)) return new Set(value);

  return new Set([value]);
};

const isCreatedInRange = (createdAt: number, options: WorkflowListOptions) => {
  if (options.createdAfter !== undefined) {
    if (createdAt <= options.createdAfter) return false;
  }

  if (options.createdBefore !== undefined) {
    if (createdAt >= options.createdBefore) return false;
  }

  return true;
};

const newestFirst = (a: WorkflowListItem, b: WorkflowListItem) => {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  if (a.id < b.id) return 1;
  if (a.id > b.id) return -1;

  return 0;
};

// Scans every meta key, so filters cost a full pass; Postgres uses indexes.
const listRedisWorkflows = async (
  redis: RedisClient,
  options: WorkflowListOptions,
) => {
  const names = toFilter(options.name);
  const statuses = toFilter(options.status);
  const partitionKeys = toFilter(options.partitionKey);
  const results: WorkflowListItem[] = [];

  let match = "workflow:*:meta:*";

  if (typeof options.name === "string") {
    match = `workflow:${options.name.replace(GLOB_CHARACTERS, "\\$&")}:meta:*`;
  }

  let cursor = "0";

  do {
    const reply = await redis.send("SCAN", [
      cursor,
      "MATCH",
      match,
      "COUNT",
      "100",
    ]);

    const [next, keys] = reply as ScanReply;

    cursor = String(next);

    for (const key of keys) {
      const marker = ":meta:";
      const index = key.lastIndexOf(marker);

      if (index === -1) continue;

      const id = key.slice(index + marker.length);

      if (!id) continue;

      const meta = await readHash(redis, key);

      if (Object.keys(meta).length === 0) continue;
      if (!meta.name) continue;
      if (!meta.status) continue;
      if (names && !names.has(meta.name)) continue;
      if (statuses && !statuses.has(meta.status as WorkflowStatus)) continue;
      if (partitionKeys && !partitionKeys.has(meta.partitionKey ?? "")) {
        continue;
      }
      if (!meta.createdAt) continue;
      if (!meta.updatedAt) continue;

      const createdAt = Number(meta.createdAt);

      if (!isCreatedInRange(createdAt, options)) continue;

      results.push({
        id,
        name: meta.name,
        status: meta.status as WorkflowStatus,
        createdAt,
        updatedAt: Number(meta.updatedAt),
        completedAt: optionalTimestamp(meta.completedAt ?? ""),
        failedAt: optionalTimestamp(meta.failedAt ?? ""),
        cancelledAt: optionalTimestamp(meta.cancelledAt ?? ""),
      });
    }
  } while (cursor !== "0");

  results.sort(newestFirst);

  return results.slice(0, options.limit);
};

// Missing hash fields arrive as null (RESP2) or false (RESP3).
const text = (value: unknown) => {
  if (typeof value === "string") return value;

  return "";
};

const commitArguments = (input: StoreCommitInput) => {
  const { dueAt, slotTtlMs, retention } = input;
  let due = "";
  let ttl = "";
  let trackedAt = "";
  let slotExpiry = "";

  if (dueAt !== undefined) {
    due = String(dueAt);

    if (slotTtlMs !== undefined) slotExpiry = String(dueAt + slotTtlMs);
  }

  if (retention) {
    due = "done";

    if (retention.ttlMs !== undefined) ttl = String(retention.ttlMs);

    if (retention.trackedAt !== undefined) {
      trackedAt = String(retention.trackedAt);
    }
  }

  return [due, ttl, trackedAt, slotExpiry];
};

export const REDIS_STORE_SPEC: WorkflowStoreSpec<RedisClient> = {
  supportsTransactions: false,

  commit: async ({ client, name }, input) => {
    const { executionId, leaseToken, payloads, capacityKey } = input;

    const result = await client.send("EVAL", [
      COMMIT,
      "6",
      keys.lease(name, executionId),
      keys.history(name, executionId),
      keys.meta(name, executionId),
      keys.due(name),
      keys.terminal(name),
      keys.capacity(name, capacityKey),
      leaseToken,
      executionId,
      String(payloads.length),
      ...commitArguments(input),
      ...payloads,
      ...metaEntries(input.fields ?? {}),
    ]);

    const code = Number(result);

    if (code === 0) return { committed: false };

    return { committed: true, cancelRequested: code === 2 };
  },

  requestCancel: async ({ client, name }, executionId) => {
    const result = await client.send("EVAL", [
      CANCEL_EXECUTION,
      "2",
      keys.meta(name, executionId),
      keys.due(name),
      executionId,
      String(Date.now()),
    ]);

    if (!Array.isArray(result)) return null;

    const [accepted, status, updatedAt, cancelledAt, createdAt] = result;

    return {
      accepted: Number(accepted) === 1,
      status: text(status) as WorkflowStatus,
      updatedAt: text(updatedAt),
      cancelledAt: text(cancelledAt),
      createdAt: text(createdAt),
    };
  },

  loadHistory: async ({ client, name }, executionId) => {
    const rows = await client.send("LRANGE", [
      keys.history(name, executionId),
      "0",
      "-1",
    ]);

    return (rows ?? []) as string[];
  },

  createExecution: async ({ client, name }, executionId, fields, started) => {
    const result = await client.send("EVAL", [
      CREATE_EXECUTION,
      "4",
      keys.meta(name, executionId),
      keys.history(name, executionId),
      keys.due(name),
      keys.terminal(name),
      executionId,
      started,
      String(Date.now()),
      ...metaEntries(fields),
    ]);

    return Number(result) === 1;
  },

  getMeta: async ({ client, name }, executionId) => {
    const data = await readHash(client, keys.meta(name, executionId));

    if (Object.keys(data).length === 0) return null;

    return data as unknown as WorkflowMeta;
  },

  claimDue: async ({ client, name }, token, ttlMs) => {
    const executionId = await client.send("EVAL", [
      CLAIM_DUE,
      "1",
      keys.due(name),
      String(Date.now()),
      String(ttlMs),
      token,
    ]);

    if (typeof executionId !== "string") return null;

    return executionId;
  },

  extendLease: async ({ client, name }, input) => {
    const { executionId, token, ttlMs, capacityKey } = input;

    const result = await client.send("EVAL", [
      EXTEND_LEASE,
      "3",
      keys.lease(name, executionId),
      keys.due(name),
      keys.capacity(name, capacityKey),
      token,
      String(ttlMs),
      executionId,
      String(Date.now() + ttlMs),
    ]);

    return Number(result) === 1;
  },

  releaseLease: async ({ client, name }, input) => {
    const { executionId, token, ttlMs, capacityKey, dueAt } = input;

    await client.send("EVAL", [
      RELEASE_LEASE,
      "3",
      keys.lease(name, executionId),
      keys.due(name),
      keys.capacity(name, capacityKey),
      token,
      executionId,
      String(dueAt),
      String(dueAt + ttlMs),
    ]);
  },

  acquireCapacity: async (
    { client, name },
    capacityKey,
    executionId,
    limit,
    ttlMs,
  ) => {
    const now = Date.now();

    const result = await client.send("EVAL", [
      ACQUIRE_CAPACITY,
      "1",
      keys.capacity(name, capacityKey),
      executionId,
      String(limit),
      String(now),
      String(now + ttlMs),
    ]);

    return Number(result) === 1;
  },

  resumeExecution: async ({ client, name }, executionId, resumed, now) => {
    const result = await client.send("EVAL", [
      RESUME_EXECUTION,
      "4",
      keys.meta(name, executionId),
      keys.history(name, executionId),
      keys.due(name),
      keys.terminal(name),
      executionId,
      String(now),
      resumed,
    ]);

    if (typeof result !== "string") return null;

    return result;
  },

  trimTerminal: async ({ client, name }, max) => {
    await client.send("EVAL", [
      TRIM_TERMINAL,
      "1",
      keys.terminal(name),
      String(max),
    ]);
  },

  list: listRedisWorkflows,
};

export const redisStore = (redis: RedisClient) =>
  createWorkflowStore(REDIS_STORE_SPEC, redis);
