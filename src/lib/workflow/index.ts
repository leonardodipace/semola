import { setTimeout as delay } from "node:timers/promises";
import { mightThrow, mightThrowSync } from "../errors/index.js";
import { readHash } from "../redis/reply.js";
import type { RedisClient } from "../redis/types.js";
import { GLOBAL_CAPACITY_KEY, WorkflowEngine } from "./engine.js";
import {
  DuplicateWorkflowError,
  NotFoundError,
  WorkflowStoreError,
} from "./errors.js";
import { parseHistory } from "./history.js";
import { fromJson, toJson } from "./json.js";
import { WorkflowStore } from "./store.js";
import type {
  ResolvePartitionKeyInput,
  ScanReply,
  StepSnapshot,
  Workflow,
  WorkflowErrorClass,
  WorkflowExecutionRef,
  WorkflowListItem,
  WorkflowListOptions,
  WorkflowMeta,
  WorkflowOptions,
  WorkflowStartOptions,
  WorkflowStartSyncOptions,
  WorkflowStartSyncResult,
  WorkflowStatus,
} from "./types.js";

const registry = new Set<string>();

// Names startSync rebuilds as plain Errors without a warning: Error, the
// built-ins, and the failures the engine itself records.
const UNLISTED_ERROR_NAMES = new Set([
  "Error",
  "AggregateError",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
  "NonRetryableStepError",
  "SerializationError",
]);

const optionalTimestamp = (raw: string) => {
  if (!raw) return null;

  return Number(raw);
};

const storedPartitionKey = (raw: string) => {
  if (!raw) return null;
  if (raw === GLOBAL_CAPACITY_KEY) return null;

  return raw;
};

// An empty name stores nothing to match on, and one inherited from Error or a
// built-in like TypeError would also match failures the class never threw.
const setsOwnName = (ErrorClass: WorkflowErrorClass, instance: Error) => {
  if (!instance.name) return false;
  if (Object.hasOwn(instance, "name")) return true;

  return Object.hasOwn(ErrorClass.prototype, "name");
};

// Keyed by the `name` an instance gets, which is what history stores.
const errorClassesByName = (classes: WorkflowErrorClass[] = []) => {
  const byName = new Map<string, WorkflowErrorClass>();

  for (const ErrorClass of classes) {
    const [constructError, instance] = mightThrowSync(() => new ErrorClass());

    if (constructError) {
      throw new WorkflowStoreError(
        `errors: ${ErrorClass.name} must be constructible without arguments: ${constructError.message}`,
      );
    }

    if (!setsOwnName(ErrorClass, instance)) {
      throw new WorkflowStoreError(
        `errors: ${ErrorClass.name} must set its own name`,
      );
    }

    const { name } = instance;

    if (byName.has(name)) {
      throw new WorkflowStoreError(
        `errors: more than one class is named "${name}"`,
      );
    }

    byName.set(name, ErrorClass);
  }

  return byName;
};

// Only name and message are stored, so fields a constructor sets are not
// restored.
const restoreError = (
  errorClasses: Map<string, WorkflowErrorClass>,
  message: string,
  name?: string,
) => {
  const error = new Error(message);

  if (!name) return error;

  error.name = name;

  const ErrorClass = errorClasses.get(name);

  if (ErrorClass) Object.setPrototypeOf(error, ErrorClass.prototype);

  return error;
};

const toFilter = <T extends string>(value: T | T[] | undefined) => {
  if (value === undefined) return null;

  if (Array.isArray(value)) return new Set(value);

  return new Set([value]);
};

export const listWorkflows = async (
  redis: RedisClient,
  options?: WorkflowListOptions,
) => {
  const names = toFilter(options?.name);
  const statuses = toFilter(options?.status);
  const results: WorkflowListItem[] = [];

  let match = "workflow:*:meta:*";

  if (typeof options?.name === "string") {
    match = `workflow:${options.name}:meta:*`;
  }

  let cursor = "0";

  do {
    const [scanError, scanned] = await mightThrow(
      redis.send("SCAN", [cursor, "MATCH", match, "COUNT", "100"]),
    );

    if (scanError) {
      throw new WorkflowStoreError("Unable to scan workflow executions");
    }

    const [next, keys] = scanned as ScanReply;

    cursor = String(next);

    for (const key of keys) {
      const marker = ":meta:";
      const index = key.lastIndexOf(marker);

      if (index === -1) continue;

      const id = key.slice(index + marker.length);

      if (!id) continue;

      const [readError, meta] = await mightThrow(readHash(redis, key));

      if (readError) {
        throw new WorkflowStoreError(
          `Unable to read metadata for execution ${id}`,
        );
      }

      if (Object.keys(meta).length === 0) continue;
      if (!meta.name) continue;
      if (!meta.status) continue;
      if (names && !names.has(meta.name)) continue;
      if (statuses && !statuses.has(meta.status as WorkflowStatus)) continue;
      if (!meta.createdAt) continue;
      if (!meta.updatedAt) continue;

      results.push({
        id,
        name: meta.name,
        status: meta.status as WorkflowStatus,
        createdAt: Number(meta.createdAt),
        updatedAt: Number(meta.updatedAt),
        completedAt: optionalTimestamp(meta.completedAt ?? ""),
        failedAt: optionalTimestamp(meta.failedAt ?? ""),
        cancelledAt: optionalTimestamp(meta.cancelledAt ?? ""),
        cancelRequestedAt: optionalTimestamp(meta.cancelRequestedAt ?? ""),
        partitionKey: storedPartitionKey(meta.partitionKey ?? ""),
      });
    }
  } while (cursor !== "0");

  return results;
};

const requireMeta = async (store: WorkflowStore, executionId: string) => {
  const meta = await store.getMeta(executionId);

  if (!meta) {
    throw new NotFoundError(`Workflow execution ${executionId} not found`);
  }

  return meta;
};

export const getWorkflow = async <TInput = unknown, TResult = unknown>(
  redis: RedisClient,
  { name, executionId }: WorkflowExecutionRef,
) => {
  const store = new WorkflowStore(redis, name);
  const meta = await requireMeta(store, executionId);
  const input = fromJson<TInput>(meta.input, "input");
  const view = parseHistory(await store.loadHistory(executionId));
  const steps: StepSnapshot[] = [];

  for (const state of view.steps.values()) {
    if (state.status !== "completed") continue;

    steps.push({
      name: state.stepName,
      completedAt: state.completedAt,
    });
  }

  let result: TResult | null = null;

  if (meta.result) {
    result = fromJson<TResult>(meta.result, "result");
  }

  let error: string | null = null;
  let errorName: string | null = null;

  if (meta.error) {
    error = meta.error;
    errorName = "Error";
  }

  // A failure with an empty message is marked only by its name.
  if (meta.errorName) {
    error = meta.error;
    errorName = meta.errorName;
  }

  // The forward failure that started an unwind wins over a later undo error.
  if (meta.originalError !== undefined) {
    error = meta.originalError;
    errorName = meta.originalErrorName ?? "Error";
  }

  let compensationError: string | null = null;
  let compensationErrorName: string | null = null;

  if (meta.compensationError !== undefined) {
    compensationError = meta.compensationError;
    compensationErrorName = meta.compensationErrorName ?? "Error";
  }

  return {
    id: executionId,
    name: meta.name,
    status: meta.status as WorkflowStatus,
    input,
    result,
    error,
    errorName,
    compensationError,
    compensationErrorName,
    createdAt: Number(meta.createdAt),
    updatedAt: Number(meta.updatedAt),
    completedAt: optionalTimestamp(meta.completedAt),
    failedAt: optionalTimestamp(meta.failedAt),
    cancelledAt: optionalTimestamp(meta.cancelledAt),
    cancelRequestedAt: optionalTimestamp(meta.cancelRequestedAt),
    partitionKey: storedPartitionKey(meta.partitionKey),
    steps,
  };
};

export const getWorkflowHistory = async (
  redis: RedisClient,
  { name, executionId }: WorkflowExecutionRef,
) => {
  const store = new WorkflowStore(redis, name);

  const rows = await store.loadHistory(executionId);

  if (rows.length === 0) {
    throw new NotFoundError(`Workflow execution ${executionId} not found`);
  }

  return parseHistory(rows).events;
};

export const cancelWorkflow = async (
  redis: RedisClient,
  { name, executionId }: WorkflowExecutionRef,
) => {
  const store = new WorkflowStore(redis, name);

  const request = await store.requestCancel(executionId);

  if (!request) {
    throw new NotFoundError(`Workflow execution ${executionId} not found`);
  }

  return {
    status: request.status,
    executionId,
    updatedAt: Number(request.updatedAt),
    cancelledAt: optionalTimestamp(request.cancelledAt),
    createdAt: Number(request.createdAt),
  };
};

const resolvePartitionKey = <TInput, TResult>(
  input: ResolvePartitionKeyInput<TInput, TResult>,
) => {
  const { options, input: workflowInput, startOptions } = input;

  if (startOptions.partitionKey !== undefined) {
    if (!startOptions.partitionKey) {
      throw new WorkflowStoreError("Partition key must be a non-empty string");
    }

    return startOptions.partitionKey;
  }

  if (!options.partitionBy) return GLOBAL_CAPACITY_KEY;

  const partitionKey = options.partitionBy(workflowInput);

  if (!partitionKey) {
    throw new WorkflowStoreError("Partition key must be a non-empty string");
  }

  return partitionKey;
};

const resolveExecutionId = (startOptions: WorkflowStartOptions) => {
  if (startOptions.executionId === undefined) {
    return crypto.randomUUID();
  }

  if (!startOptions.executionId) {
    throw new WorkflowStoreError("Execution id must be a non-empty string");
  }

  if (startOptions.executionId.includes(":")) {
    throw new WorkflowStoreError('Execution id must not contain ":"');
  }

  return startOptions.executionId;
};

export const defineWorkflow = <TInput, TResult = void>(
  options: WorkflowOptions<TInput, TResult>,
): Workflow<TInput, TResult> => {
  if (registry.has(options.name)) {
    throw new DuplicateWorkflowError(
      `Workflow "${options.name}" is already defined in this process`,
    );
  }

  const errorClasses = errorClassesByName(options.errors);
  const warnedNames = new Set<string>();
  const store = new WorkflowStore(options.redis, options.name);
  const engine = new WorkflowEngine(options, store, ({ name, message }) => {
    warnUnregistered(name);

    return restoreError(errorClasses, message, name);
  });
  engine.start();

  const createExecution = async (
    input: TInput,
    startOptions: WorkflowStartOptions = {},
  ) => {
    const executionId = resolveExecutionId(startOptions);
    const partitionKey = resolvePartitionKey({ options, input, startOptions });
    const serializedInput = toJson(input, "input");
    const now = Date.now();

    const created = await store.createExecution(executionId, {
      name: options.name,
      status: "pending",
      input: serializedInput,
      result: "",
      error: "",
      createdAt: String(now),
      updatedAt: String(now),
      completedAt: "",
      failedAt: "",
      cancelledAt: "",
      partitionKey,
      cancelRequestedAt: "",
    });

    if (!created) {
      return { executionId, created: false as const };
    }

    return { executionId, created: true as const };
  };

  const start = async (
    input: TInput,
    startOptions: WorkflowStartOptions = {},
  ) => {
    const { executionId, created } = await createExecution(input, startOptions);

    if (!created) {
      throw new WorkflowStoreError(
        `Workflow execution ${executionId} already exists`,
      );
    }

    return {
      executionId,
      status: "pending" as const,
    };
  };

  // One script decides and applies the resume; replay restarts the failed
  // steps at attempt 1 (see WorkflowResumed in history.ts).
  const resume = async (executionId: string) => {
    const outcome = await store.resumeExecution(executionId);

    if (outcome === null) {
      throw new NotFoundError(`Workflow execution ${executionId} not found`);
    }

    if (outcome === "unwound") {
      throw new WorkflowStoreError(
        `Workflow execution ${executionId} cannot be resumed after compensation`,
      );
    }

    if (outcome !== "resumed") {
      throw new WorkflowStoreError(
        `Workflow execution ${executionId} is ${outcome}, only failed executions can be resumed`,
      );
    }

    return {
      executionId,
      status: "pending" as const,
    };
  };

  const get = (executionId: string) =>
    getWorkflow<TInput, TResult>(options.redis, {
      name: options.name,
      executionId,
    });

  const history = (executionId: string) =>
    getWorkflowHistory(options.redis, { name: options.name, executionId });

  const cancel = (executionId: string) =>
    cancelWorkflow(options.redis, { name: options.name, executionId });

  // Without this, instanceof against an unlisted class fails silently.
  const warnUnregistered = (name?: string) => {
    if (!name) return;
    if (errorClasses.has(name)) return;
    if (UNLISTED_ERROR_NAMES.has(name)) return;
    if (warnedNames.has(name)) return;

    warnedNames.add(name);

    console.warn(
      `workflow "${options.name}": failure "${name}" is not listed in errors, so startSync and onFail return it as a plain Error. Add its class to defineWorkflow({ errors }) to rebuild it.`,
    );
  };

  // The forward failure that started an unwind wins over a later undo error.
  const failureOf = (meta: WorkflowMeta) => {
    if (meta.originalError !== undefined) {
      warnUnregistered(meta.originalErrorName);

      return restoreError(
        errorClasses,
        meta.originalError,
        meta.originalErrorName,
      );
    }

    if (meta.errorName) {
      warnUnregistered(meta.errorName);

      return restoreError(errorClasses, meta.error, meta.errorName);
    }

    if (meta.error) return restoreError(errorClasses, meta.error);

    return new Error("workflow failed");
  };

  const startSync = async (
    input: TInput,
    syncOptions: WorkflowStartSyncOptions = {},
  ): Promise<WorkflowStartSyncResult<TResult>> => {
    const { timeoutMs, cancelOnTimeout, ...startOptions } = syncOptions;

    if (timeoutMs !== undefined) {
      if (!Number.isFinite(timeoutMs)) {
        throw new WorkflowStoreError("timeoutMs must be a finite number");
      }

      if (timeoutMs < 0) {
        throw new WorkflowStoreError("timeoutMs must be a non-negative number");
      }
    }

    const { executionId } = await createExecution(input, startOptions);
    const pollInterval = options.pollInterval ?? 100;
    let deadline: number | undefined;
    let deadlineRechecked = false;

    if (timeoutMs !== undefined) {
      deadline = Date.now() + timeoutMs;
    }

    while (true) {
      // Meta alone decides the outcome; get() would also load the history.
      const meta = await requireMeta(store, executionId);

      if (meta.status === "completed") {
        return {
          executionId,
          status: "completed",
          result: meta.result ? fromJson<TResult>(meta.result, "result") : null,
          error: null,
        };
      }

      if (meta.status === "cancelled") {
        return {
          executionId,
          status: "cancelled",
          result: null,
          error: null,
        };
      }

      if (meta.status === "failed") {
        return {
          executionId,
          status: "failed",
          result: null,
          error: failureOf(meta),
        };
      }

      if (deadline !== undefined) {
        if (Date.now() >= deadline) {
          // One more poll so a terminal transition that raced the deadline
          // is not reported as timeout.
          if (!deadlineRechecked) {
            deadlineRechecked = true;
            continue;
          }

          if (cancelOnTimeout) await cancel(executionId);

          return {
            executionId,
            status: "timeout",
            result: null,
            error: null,
          };
        }

        await delay(Math.min(pollInterval, deadline - Date.now()));
        continue;
      }

      await delay(pollInterval);
    }
  };

  const stop = async () => {
    await engine.stop();
    registry.delete(options.name);
  };

  registry.add(options.name);

  return {
    name: options.name,
    start,
    startSync,
    resume,
    get,
    history,
    cancel,
    stop,
  };
};

export {
  DuplicateWorkflowError,
  NonRetryableStepError,
  NotFoundError,
  SerializationError,
  WorkflowStoreError,
} from "./errors.js";

export type {
  HistoryEvent,
  StepCompensateContext,
  StepCompensateHandler,
  StepContext,
  StepHandler,
  StepOptions,
  StepSnapshot,
  Workflow,
  WorkflowCancelResult,
  WorkflowErrorClass,
  WorkflowEventContext,
  WorkflowExecution,
  WorkflowExecutionRef,
  WorkflowFailContext,
  WorkflowHandlerContext,
  WorkflowHooks,
  WorkflowListItem,
  WorkflowListOptions,
  WorkflowOptions,
  WorkflowRetryBackoff,
  WorkflowSleepOptions,
  WorkflowStartOptions,
  WorkflowStartResult,
  WorkflowStartSyncOptions,
  WorkflowStartSyncResult,
  WorkflowStartSyncStatus,
  WorkflowStatus,
  WorkflowStepErrorContext,
  WorkflowStepErrorRecord,
  WorkflowStepRetryContext,
} from "./types.js";
