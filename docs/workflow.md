---
title: Workflow
description: Semola durable workflows - multi-step jobs on Redis or Postgres with resumable steps and retries
---

Durable workflows on Redis or Postgres. Event history, deterministic replay, inline steps, multi-replica leases, and crashed or stalled runs that any replica picks up once `lockTTL` passes.
Workflows run multi-step processes that survive restarts. Each named `step` caches its result in the store, so replay and reclaim skip work that already succeeded.

Pick a store with `redisStore()` or `postgresStore()` (see [Stores](#stores)). Both give the same guarantees and the same API.

Workflow names must be unique in the process. Execution IDs must be unique per workflow name.

## Import

```typescript
import {
  cancelWorkflow,
  defineWorkflow,
  getWorkflow,
  listWorkflows,
  NotFoundError,
  postgresStore,
  redisStore,
  type WorkflowExecution,
} from "semola/workflow";
```

Also exported: `DuplicateWorkflowError`, `NonRetryableStepError`, `SerializationError`, `WorkflowStoreError`, and the public workflow types (`Workflow`, `WorkflowOptions`, `WorkflowStore`, `WorkflowTransaction`, hooks/status/start/cancel shapes, `WorkflowListItem`, etc.).

## Stores

A store holds executions, their history, leases, and capacity slots. Build one and pass it to every `defineWorkflow`, `listWorkflows`, `getWorkflow`, and `cancelWorkflow` call that should share it.

```typescript
// Redis: Bun.RedisClient as-is, or ioredis, node-redis, or Valkey GLIDE
// through a semola/redis adapter.
const store = redisStore(new Bun.RedisClient(process.env.REDIS_URL));
```

```typescript
import pg from "pg";
import postgres from "postgres";
import { fromPg, fromPostgresJs } from "semola/orm";

// Postgres: Bun.SQL as-is, or node-postgres / postgres.js through the
// semola/orm adapters.
const store = postgresStore(new Bun.SQL(url));
const viaPg = postgresStore(fromPg(new pg.Pool({ connectionString })));
const viaPostgresJs = postgresStore(fromPostgresJs(postgres(url)));
```

`postgresStore` throws `WorkflowStoreError` for a SQLite client or a client that is not wrapped. Connection pooling belongs to your client.

### Postgres tables

The Postgres store creates its tables on first use and applies its own schema changes the same way, under an advisory lock, so replicas starting together are safe. It never touches other tables. Tables are created unqualified, so they land in the first schema of the connection's `search_path`.

| Table | Contents |
|-------|----------|
| `semola_workflow_executions` | one row per execution: `workflow_name`, `execution_id` (primary key), `status`, `partition_key`, `created_at` and `due_at` (ms epoch), `expires_at` (retention), and a `data` jsonb column the store owns (input, result, errors, timestamps, lease, capacity slot) |
| `semola_workflow_history` | append-only events per execution, ordered by `seq`; deleted with their execution |
| `semola_workflow_migrations` | applied schema versions |

Indexes cover claiming due work and listing by name, status, partition key, and `created_at`. Read `data` as opaque: its shape may change between versions without a migration on your side.

A terminal write sets `expires_at` from `retentionTTL` (or deletes the execution when it is `0`). Past `expires_at`, an execution reads as missing everywhere and its id can be reused; the row is deleted by a later terminal write of the same workflow.

Leases and retention expiry use the database clock. Due times and capacity slots use the worker clock, as on Redis.

Postgres `jsonb` cannot hold NUL characters or lone surrogates, so the Postgres store replaces them with U+FFFD in failure messages and names. Input, results, step outputs, and history are stored as JSON text and keep them. Postgres text cannot hold NUL at all, so a workflow name, execution id, or partition key containing one fails with `WorkflowStoreError`.

## Quick start

This registers embedded workers, starts one execution, then reads its current status. During replay, completed named steps are loaded from the store instead of running again.

```typescript
const onboard = defineWorkflow<{ userId: string }, { ok: true }>({
  name: "onboard-user",
  store,
  handler: async ({ input, step, sleep }) => {
    await step("send-email", async () => {
      await emailClient.send(input.userId);
    });

    await sleep(1000);

    await step("provision", async () => {
      await provision(input.userId);
    });

    return { ok: true };
  },
});

const { executionId } = await onboard.start({ userId: "u_1" });
const execution = await onboard.get(executionId);
```

`start()` enqueues work for embedded workers and returns `pending`. Poll `get(executionId)` for the eventual result. Call `stop()` on shutdown.

`startSync()` starts (or attaches to) an execution and waits until it is terminal (`completed` / `failed` / `cancelled`). It does not throw on child failure: read `status` and `error`. Use it inside a parent `step` so replay reuses the memoized child result instead of waiting again.

## Durability model

Each execution has an append-only event history in the store. A single lease owner advances the workflow by:

1. Loading history
2. Replaying the workflow function from the start
3. Resolving completed `step` / `sleep` calls from history (no side effects)
4. Running the next incomplete step **inline** under the same lease, or scheduling a durable timer, or completing / failing / cancelling

Side effects belong inside `step`. Workflow code outside `step` / `sleep` must be deterministic relative to history: no raw `Date.now()`, `Math.random()`, network, or unseeded nondeterminism.

Steps are **at-least-once**. `step` bodies must be idempotent; a crash mid-step may re-run the handler. Input, result, and step outputs are always JSON (`JSON.stringify` / `JSON.parse`). A step output or workflow result that cannot be serialized (a `BigInt`, a circular object) fails the run without retrying, and compensates the steps that already started.

## Multi-replica and automatic recovery

N Bun processes may register the same workflow `name` against the same store. Each execution has a due time (when it next needs advancing) and a lease (`lockTTL`). A worker claims a due execution by taking its lease and pushing its due time `lockTTL` ahead; the heartbeat keeps pushing it while the run is alive. When the run stops it leaves the due time at the next thing it waits for: a `sleep`'s fire time or a retry's backoff. Sleeping executions cost nothing until they are due.

If a replica dies mid-run, its execution simply comes due again once `lockTTL` passes, and any replica (or the same process after restart) picks it up. If a run hits an internal error instead (for example a store failure), the replica hands the execution back to be retried after `retryBackoff.baseDelay` (at least `pollInterval`). There is no orphan scan, and you do not need to call `resume()` for crash recovery.

Unreadable stored input or history does not retry: the execution becomes `failed` with a `SerializationError`, without a history event or `onFail`. `get()` throws for it; use `startSync` or `listWorkflows`.

The heartbeat that keeps a lease alive runs on the same event loop as your steps. A step that blocks the event loop with synchronous work for longer than about 60% of `lockTTL` loses its lease, and another replica may start the same step while the first is still running. Keep steps async, or raise `lockTTL` for long synchronous work.

History and status writes are lease-fenced (compare-and-set against the lease token). Each state transition is atomic (one Redis script, or one Postgres transaction), so history and status never disagree after a crash: a terminal event, its final status, leaving the due set, and retention are written together, as are `CompensationStarted` and status `compensating`. A writer that loses the lease cannot write; the new owner continues from history. While an execution is leased, the lease holder is the only writer of its history, so it loads history once per lease and keeps it in memory. Client paths do not take a lease: `start` creates meta, the first history event, and the due entry in one write; `resume` is one compare-and-set on a failed execution; `cancel` sets a flag on meta (never history), which the lease holder sees on its next write. Losing a lease aborts the local forward `signal` so the handler can stop; another replica may still re-run the step once the execution comes due again (at-least-once).

`resume(executionId)` re-queues a **failed** execution in one atomic step: only while meta status is still `failed` and no unwind has started, it removes the retention TTL, appends a resume event (replay restarts failed steps at attempt 1), sets `pending`, and makes it due now. `pending` / `running` / `compensating` / `completed` / `cancelled` executions reject, as do failed executions that already started compensation. Concurrent `resume` calls on the same execution apply once; the others reject. A later failure needs a new resume event even if an older `WorkflowResumed` is already in history.

## Examples

### Start and inspect an execution

`start()` enqueues work and immediately returns `pending`. Pass a custom `executionId` when you want a stable key (non-empty, no `:`). Poll `get()` for the terminal result.

```typescript
const { executionId, status } = await onboard.start(
  { userId: "u_1" },
  { executionId: "onboard-u_1" },
);
// status: "pending"

let execution = await onboard.get(executionId);

while (
  execution.status === "pending" ||
  execution.status === "running" ||
  execution.status === "compensating"
) {
  await Bun.sleep(100);
  execution = await onboard.get(executionId);
}

console.log(execution.status, execution.result, execution.error);
// error: failure message; errorName: its `name` (both null until a failure is recorded)
// compensationError / compensationErrorName: why the unwind failed (null unless it did)
console.log(execution.steps);
// steps: { name, completedAt }[] - return values stay in history, not on get()
```

### Wait for a child workflow

`startSync(input, { executionId?, partitionKey?, timeoutMs?, cancelOnTimeout? })` starts the run and waits through `pending` / `running` / `compensating` until a final status. If `executionId` already exists, it attaches and waits instead of throwing `WorkflowStoreError`. Attach keeps the prior run's input and partition key; the new call's values are ignored.

On failure, `error` is an `Error` with the `name` and message of the original forward failure (not a later compensate error), rebuilt as its class when that class is in [`errors`](#fail-without-retrying). If a compensate handler also fails, `get().error` and `get().errorName` still hold the forward failure, and `get().compensationError` and `get().compensationErrorName` hold the compensate error. Cancel-triggered compensation that then fails puts the compensate error in both (there was no forward failure).

```typescript
const parent = defineWorkflow<{ userId: string }, { ok: true }>({
  name: "parent",
  store,
  handler: async ({ input, step }) => {
    await step("onboard", async () => {
      const child = await onboard.startSync(
        { userId: input.userId },
        {
          executionId: `onboard-${input.userId}`,
          timeoutMs: 30_000,
          cancelOnTimeout: true,
        },
      );

      if (child.status !== "completed") {
        throw new Error(`onboard ${child.status}`);
      }

      return child.result;
    });

    return { ok: true };
  },
});
```

`timeoutMs` must be a non-negative finite number. It returns `{ status: "timeout", result: null, error: null }`. With `cancelOnTimeout`, it calls `cancel()` first. Poll interval matches the workflow `pollInterval`.

### Cancel an execution

`cancel()` records the request; it does not abort a step that is running. The return value may still be `pending`, `running`, or `compensating`. Cancelling a `completed` / `failed` / `cancelled` or `compensating` execution changes nothing and returns its current status. Poll until status is `cancelled`, or `failed` if compensation itself exhausts retries.

```typescript
const requested = await onboard.cancel(executionId);
console.log(requested.status);

let execution = await onboard.get(executionId);

while (
  execution.status !== "cancelled" &&
  execution.status !== "failed"
) {
  await Bun.sleep(100);
  execution = await onboard.get(executionId);
}

console.log(execution.cancelledAt);
```

### Resume a failed execution

`resume()` re-queues a failed execution and returns `pending`. Completed steps stay cached and are not repeated. Non-failed statuses reject. If another caller resumes the run (and a worker finishes it) before this resume applies, resume rejects and leaves that status alone.

```typescript
const execution = await onboard.get(executionId);

if (execution.status === "failed") {
  const resumed = await onboard.resume(executionId);
  console.log(resumed.status); // "pending"
}
```

### List executions

`listWorkflows()` lists executions without requiring a registered workflow instance, newest `createdAt` first. Filter by workflow name, status, and partition key (scalars or arrays), and by a `createdAt` range (`createdAfter` / `createdBefore`, exclusive, integer ms epoch). `limit` must be a positive integer. Postgres answers these from indexes; Redis scans every execution and filters in memory.

```typescript
const active = await listWorkflows(store, {
  status: ["pending", "running", "compensating"],
});

const failed = await listWorkflows(store, {
  name: "onboard-user",
  status: "failed",
  partitionKey: "u_1",
  createdAfter: Date.now() - 86_400_000,
  limit: 50,
});

for (const item of failed) {
  await onboard.resume(item.id);
}
```

Results are lightweight `WorkflowListItem` snapshots. Use `getWorkflow()` (or instance `get()`) for input, result, error, and step details. Filter `name` with a string or string array; resume through the matching workflow instance.

### Start inside a transaction

With the Postgres store, `start(input, { transaction })` writes the execution inside your transaction: workers see it only once you commit, and a rollback leaves nothing behind. `transaction` is anything with `unsafe(text, params)`, such as a `Bun.SQL` or postgres.js transaction, or `tx.$raw` in a [`semola/orm`](/docs/orm) transaction.

```typescript
await db.$transaction(async (tx) => {
  await tx.users.create({ data: { id: "u_1", email } });
  await onboard.start({ userId: "u_1" }, { transaction: tx.$raw });
});
```

A duplicate `executionId` throws `WorkflowStoreError` without aborting your transaction. With node-postgres, pass the checked-out client as `{ unsafe: async (text, params) => (await client.query(text, params)).rows }`. The Redis store throws `WorkflowStoreError` for `transaction`. `startSync` does not take `transaction`: it would wait for an execution its own transaction hides. The store creates its tables on a connection of its own, so on a single-connection pool run one `listWorkflows(store)` at boot before starting inside a transaction.

### Get or cancel by name

`getWorkflow()` and `cancelWorkflow()` take a workflow name and execution id instead of a registered workflow instance. They behave like instance `get()` and `cancel()`: same result shapes, `NotFoundError` for a missing execution, `WorkflowStoreError` when the store fails. Pass `TInput` / `TResult` to `getWorkflow` to type `input` and `result` (default `unknown`).

```typescript
for (const item of await listWorkflows(store, { status: "failed" })) {
  const execution = await getWorkflow<{ userId: string }>(store, {
    name: item.name,
    executionId: item.id,
  });

  console.log(execution.input.userId, execution.error);
}

const requested = await cancelWorkflow(store, {
  name: "onboard-user",
  executionId,
});

console.log(requested.status);
```

`cancelWorkflow()` only records the cancel request. A process running `defineWorkflow` for that name picks it up and moves the execution to `cancelled` (after unwinding `compensate` steps); until then status stays as it was. Terminal (`completed`, `failed`, `cancelled`) and `compensating` executions record no request and stay unchanged; the returned `status` shows where they are.

### Compensate steps

Pass `compensate` on a step to undo its side effects when the execution fails for good or is cancelled. The undo is registered as soon as the step **starts**, so it runs for every step that started: completed, failed (including exhausted retries or `fail()`), or still in flight or backing off when cancel arrived. Steps that never started are not undone. Undos run newest first (LIFO), so a failing step's own undo runs before earlier steps' undos.

`compensate` gets `completed`: with `completed: true`, `result` is the step's result; with `completed: false`, `result` is `undefined` and the step may have had partial effects or none at all (its handler may not even have run). Undos are at-least-once and must be idempotent.

```typescript
const onboard = defineWorkflow<{ userId: string }, { ok: true }>({
  name: "onboard-user",
  store,
  handler: async ({ input, step }) => {
    await step(
      "create-account",
      async () => createAccount(input.userId),
      {
        compensate: async ({ completed, result }) => {
          if (completed) {
            await deleteAccount(result.id);
            return;
          }

          // The step failed or was interrupted: undo whatever it managed.
          await deleteAccountIfExists(input.userId);
        },
      },
    );

    await step("send-email", async () => {
      await emailClient.send(input.userId);
    });

    return { ok: true };
  },
});
```

Status is `compensating` while unwind runs; `onFail` fires only after it ends. Each undo is an ordinary durable step named `undo:<step name>`, with the same retry policy, backoff, `fail()` and `NonRetryableStepError` handling as forward steps. A successful unwind still ends as `failed` (original error) or `cancelled`. If an undo exhausts its retries, the execution is `failed`, `get().compensationError` holds that undo's error (`get().error` keeps the forward failure), and the remaining undos do not run. If the replay diverges from history (nondeterminism, an unreadable step result, or the workflow function returning or throwing before every recorded step), the execution fails without running any undo; when a forward failure was being unwound, `error` keeps it and `compensationError` holds the divergence. If `compensate` handlers disappear after `CompensationStarted` (for example a rolling deploy), including only some of them, the execution fails closed instead of finishing without undo, with `compensationError` saying so. Unwind follows the `stepIds` snapshot on that event, so handlers added after start are not run.

`resume()` is rejected after compensation has started. Completed step results would be wrong after undo; start a new execution. Failed executions that never compensated can still be resumed.

### Fail without retrying

Call `fail(error)` inside a step for a non-retryable failure. Pass an `Error` (or subclass) so callers can branch with `instanceof`.

`onError` gets the live instance. History stores the failure's `name` and message, so list your classes in `errors` and `startSync` and `onFail` rebuild them from history on any replica. Each class must set its own unique `name` (not one inherited from `Error` or a built-in like `TypeError`) and be constructible without arguments. Only `name`, `message`, and a fresh `stack` come back: fields a constructor sets (like `code`) are not restored. A failure whose `name` is not in `errors` comes back as a plain `Error` with that `name`, and `startSync` or `onFail` logs a `console.warn` once per name (built-ins like `TypeError`, `NonRetryableStepError`, and `SerializationError` stay quiet).

```typescript
class CardDeclinedError extends Error {
  override name = "CardDeclinedError";
}

const payment = defineWorkflow<{ orderId: string }, { charged: true }>({
  name: "charge-order",
  store,
  errors: [CardDeclinedError],
  hooks: {
    onError: ({ error }) => {
      if (error instanceof CardDeclinedError) {
        // ...
      }
    },
  },
  handler: async ({ input, step }) => {
    await step("charge", async ({ fail }) => {
      const charged = await charge(input.orderId);

      if (!charged) {
        fail(new CardDeclinedError("card declined"));
      }
    });

    return { charged: true };
  },
});

const run = await payment.startSync({ orderId: "o1" });

if (run.error instanceof CardDeclinedError) {
  // ...
}

const execution = await payment.get(run.executionId);
// execution.error: "card declined", execution.errorName: "CardDeclinedError"
```

### Observe retries and completion

Hooks observe real lifecycle transitions. Hook errors do not fail the workflow.

```typescript
const sync = defineWorkflow<{ accountId: string }, { synced: true }>({
  name: "sync-account",
  store,
  retries: 2,
  hooks: {
    onRetry: ({ stepName, attempt, nextRetryDelayMs }) => {
      console.log(stepName, attempt, nextRetryDelayMs);
    },
    onComplete: ({ executionId, result }) => {
      console.log(executionId, result.synced);
    },
  },
  handler: async ({ input, step }) => {
    await step("sync", () => syncAccount(input.accountId));
    return { synced: true };
  },
});
```

### Limit concurrency by partition

Without `partitionBy`, `concurrency` is global. With `partitionBy`, it is per key. `partitionKey` on `start` overrides `partitionBy`; resume keeps the stored key.

```typescript
const deploy = defineWorkflow<{ envId: string }, void>({
  name: "deploy",
  store,
  concurrency: 3,
  partitionBy: (input) => input.envId,
  handler: async ({ input, step }) => {
    await step("apply", () => applyDeployment(input.envId));
  },
});

await deploy.start({ envId: "production" });
await deploy.start({ envId: "staging" }, { partitionKey: "shared" });
```

Different keys do not share the cap. Same-key executions are limited to `concurrency` across all replicas. Each process also runs at most `concurrency` handlers at a time, whatever the number of keys, so cross-key parallelism comes from running more replicas (or raising `concurrency`).

### Keep terminal history

`retentionTTL` controls how long completed / failed / cancelled executions stay in the store. `retentionMax` caps how many terminal executions remain per workflow name.

```typescript
const audit = defineWorkflow<{ userId: string }, { ok: true }>({
  name: "audit-user",
  store,
  retentionTTL: 60_000,
  retentionMax: 100,
  handler: async ({ input, step }) => {
    await step("record", () => recordAudit(input.userId));
    return { ok: true };
  },
});
```

Pass `Infinity` to keep forever, or `0` to delete immediately after terminal. Failed executions can be resumed only while they still exist.

### Graceful shutdown

`stop()` ends polling, waits for the runs in flight, and releases this process registration. Forward `signal` is aborted so handlers can exit; that abort does not write `WorkflowCancelled` or start compensation. Compensate `signal` is not aborted, so an undo step that is running finishes; the run then stops, and the rest of the unwind continues on whichever replica (or this process after a restart) picks the execution up next. Other replicas keep running the same workflow name; executions this process hands back are due again shortly.

```typescript
await onboard.stop();
```

## Reference

### Handler context

- `input`, `executionId`, `signal`
- `step(name, handler, options?)` - durable side effect; handler gets `{ input, signal, fail }`. `options.compensate` undoes a started step on failure or cancel; it gets `{ input, completed, result, signal, fail }` (`result` only when `completed`). Forward `signal` is aborted only by `stop()` or a lost lease. Compensate `signal` is never aborted, so cleanup can finish.
- `sleep(ms)` - durable timer (survives replay and restarts). It counts as fired once a lease holder sees its fire time pass and records `TimerFired`; it stays fired after that, even if replica clocks disagree.

`fail(error)` inside a step marks a non-retryable failure and passes that `Error` to `onError`. Same inside `compensate`. History and status store the failure's `name` and message. `throw new NonRetryableStepError(...)` remains non-retryable without going through `fail`.

### Options

- **`name`** (required) - unique per process
- **`store`** (required) - from `redisStore()` or `postgresStore()` (see [Stores](#stores))
- **`handler`** (required)
- **`retries`** - step retries before workflow fails (default: 3; `0` = fail on first error)
- **`retryBackoff`** - `{ baseDelay, multiplier, maxDelay }` (defaults: 1000 / 2x / 30000)
- **`hooks`** - `onStart`, `onRetry`, `onError`, `onFail`, `onComplete`, `onCancel` (see [Hooks](#hooks))
- **`lockTTL`** - execution lease TTL in ms (default: 300000); also how long a crashed replica's execution waits before another replica picks it up, and the grace period on capacity slots. The lease and the slot are renewed every 40% of `lockTTL` while a step runs. When a run stops to wait (`sleep`, retry backoff) the slot is kept until the wait ends plus `lockTTL`, with no process refreshing it; whoever runs the execution next renews it. If every replica is gone, the slot frees itself `lockTTL` after the execution was due. Terminal executions free their slot in the same write that records the final status.
- **`retentionTTL`** - how long terminal executions (`completed` / `failed` / `cancelled`) stay in the store, in ms (default: 86400000, 24h). `Infinity` keeps them forever. Any other value must be a non-negative number. `0` deletes them immediately after terminal. Pending, running, and compensating executions never expire. Failed executions can be `resume`d only while they still exist. Retention is applied when the execution becomes terminal, using the replica's settings at that moment; changing `retentionTTL` later does not touch executions that are already terminal.
- **`retentionMax`** - optional cap on terminal executions per workflow name. Must be a positive integer. Oldest are deleted when the cap is exceeded. Works with or without a finite `retentionTTL`.
- **`concurrency`** - max running or waiting executions per capacity key across replicas (default: 1), and the number of handlers one process runs at a time. Without `partitionBy`, all executions share one pool (key `*`). With `partitionBy`, each key has its own pool of size `concurrency` (no global cap). Each replica admits against its own `concurrency`, so if replicas disagree the effective cap is the max.
- **`partitionBy`** - `(input) => string` for per-key concurrency across replicas. Empty keys throw. Cap applies for the whole execution, including durable waits. Replaces the global `concurrency` cap. The key `*` is reserved for the unpartitioned pool.
- **`pollInterval`** - idle poll backoff ms (default: 100)
- **`errors`** - error classes `startSync` rebuilds failures into, matched by `name` (see [Fail without retrying](#fail-without-retrying)). A class without its own `name`, one that cannot be constructed without arguments, or two classes with the same `name` throws `WorkflowStoreError`

`start(input, { executionId?, partitionKey?, transaction? })` - `partitionKey` overrides `partitionBy`. `transaction` needs the Postgres store (see [Start inside a transaction](#start-inside-a-transaction)). Custom `executionId` must be non-empty and must not contain `:`. Empty `partitionKey` throws.

`startSync(input, { executionId?, partitionKey?, timeoutMs?, cancelOnTimeout? })` - same start options, then wait for a terminal status (or `timeout`). Existing `executionId` attaches instead of throwing (prior input/partition win). `timeoutMs` must be a non-negative finite number. Failure returns an `Error` on `error` (an instance of its class when listed in `errors`); does not throw.

Without `partitionBy`, `partitionKey` is stored on meta but capacity stays on the global `*` pool. Empty keys throw. The resolved key is stored on execution meta so `resume` keeps the original partition.

Failed steps retry with exponential backoff before the workflow is marked `failed`. Default `retries: 3` means 4 total attempts. `retries: 0` fails on the first error. The same retry policy applies to `compensate` handlers, and `onRetry` / `onError` fire for them too with step name `undo:<name>`.

`cancel` is honored during retry backoff and `sleep`, not only between steps. A step that is running when `cancel()` is called keeps going, its outcome is recorded, and the cancel is honored at that write; the forward `signal` is not aborted by cancel. Started steps with `compensate` unwind before status becomes `cancelled`. After terminal failure, `resume(executionId)` re-queues the execution unless compensation already ran.

### Hooks

Optional lifecycle callbacks. Hooks fire on real transitions, not every history replay: each hook fires at most once per transition, after that transition is committed. Errors a hook throws (including `onFail`) are swallowed, never fail the workflow, and the hook is not retried. A crash between the commit and the hook skips that hook, so for reliable handling reconcile against `get`, `listWorkflows`, or `startSync`.

- `onStart` - once when the execution first moves `pending` → `running`
- `onRetry` - before each step retry backoff (`attempt`, `nextRetryDelayMs`, `retriesRemaining`, …), including undo steps (`stepName` is `undo:<name>`).
- `onError` - a step's retries are exhausted or it called `fail()`, including undo steps (`undo:<name>`; may fire for both the forward step and an undo). `error` is the thrown/`fail()` `Error` instance (use `instanceof` for typed branches), even without `errors`. `errorHistory` lists that step's failed attempts since the last resume (messages as strings). For a forward step it fires before any unwind starts; use `onFail` for the final outcome.
- `onFail` - each time status becomes `failed`, after any unwind has finished, except when stored input or history cannot be parsed. `error` is the forward failure (what `startSync` returns), rebuilt from history like `startSync` does. When an undo failed after a forward failure, `compensationError` holds the undo error (the same as `get().compensationError`). A cancel whose unwind fails reports the undo error as `error`.
- `onComplete` - terminal success
- `onCancel` - terminal cancel

### Redis keys

Prefix: `workflow:`

| Key | Purpose |
|-----|---------|
| `workflow:{name}:history:{executionId}` | append-only event list, written by `start`, `resume`, and the lease holder |
| `workflow:{name}:meta:{executionId}` | status, result/error, timestamps, and `cancelRequestedAt` (set by `cancel` or `cancelWorkflow`, cleared by `resume`) |
| `workflow:{name}:lease:{executionId}` | owner token + TTL |
| `workflow:{name}:due` | sorted set of non-terminal execution ids, scored by when each next needs advancing (ms epoch) |
| `workflow:{name}:terminal` | zset of terminal execution ids when `retentionMax` is set |
| `workflow:{name}:capacity:{key}` | sorted set of execution ids holding a capacity slot, scored by slot expiry (ms epoch). Key `*` is the unpartitioned pool; `partitionBy` keys are per-key pools |

With the Redis store, terminal `meta` and `history` keys receive `PEXPIRE` from `retentionTTL` in the same script that records the terminal status (or are `UNLINK`ed there when `retentionTTL` is `0`). `retentionMax` trimming runs right after that terminal write. Leases and capacity slots keep using `lockTTL`. `listWorkflows` skips empty SCAN hits (expired tombstones).

### Notes

- Keep `step` / `sleep` call order and names stable across deploys; replay matches history by call sequence (`a0`, `a1`, …), and a renamed step at the same position is nondeterminism.
- Duplicate `defineWorkflow({ name })` in the same process throws `DuplicateWorkflowError`.
- Workers run embedded in your Bun process against the store, not as a separate matching service.
- `get().steps` is `{ name, completedAt }[]` from completed history events (not a separate meta cache). Step return values are not exposed on `get()`.
- Successful step results are written to history even if cancel arrives mid-handler; the next advance then honors cancel.
- `compensate` runs for every started step (completed or not), newest first. Undos are at-least-once and must be idempotent and tolerate partial or no effects. `resume()` after compensation throws.

### Statuses

`pending` | `running` | `compensating` | `completed` | `failed` | `cancelled`
