import { setTimeout as delay } from "node:timers/promises";
import { mightThrowSync } from "../errors/index.js";
import { WorkflowEngine } from "./engine.js";
import {
  DuplicateWorkflowError,
  NotFoundError,
  WorkflowStoreError,
} from "./errors.js";
import { parseHistory } from "./history.js";
import { fromJson, optionalTimestamp, toJson } from "./json.js";
import type {
  ExecutionStore,
  ResolvePartitionKeyInput,
  StepSnapshot,
  Workflow,
  WorkflowErrorClass,
  WorkflowExecutionRef,
  WorkflowListOptions,
  WorkflowMeta,
  WorkflowOptions,
  WorkflowStartOptions,
  WorkflowStartSyncOptions,
  WorkflowStartSyncResult,
  WorkflowStatus,
  WorkflowStore,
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

const requireInteger = (label: string, value: number | undefined) => {
  if (value === undefined) return;
  if (Number.isSafeInteger(value)) return;

  throw new WorkflowStoreError(`${label} must be an integer`);
};

export const listWorkflows = async (
  store: WorkflowStore,
  options: WorkflowListOptions = {},
) => {
  requireInteger("createdAfter", options.createdAfter);
  requireInteger("createdBefore", options.createdBefore);

  if (options.limit !== undefined) {
    if (!Number.isSafeInteger(options.limit)) {
      throw new WorkflowStoreError("limit must be a positive integer");
    }

    if (options.limit < 1) {
      throw new WorkflowStoreError("limit must be a positive integer");
    }
  }

  return store.list(options);
};

const requireMeta = async (store: ExecutionStore, executionId: string) => {
  const meta = await store.getMeta(executionId);

  if (!meta) {
    throw new NotFoundError(`Workflow execution ${executionId} not found`);
  }

  return meta;
};

export const getWorkflow = async <TInput = unknown, TResult = unknown>(
  workflowStore: WorkflowStore,
  { name, executionId }: WorkflowExecutionRef,
) => {
  const store = workflowStore.open(name);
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
    steps,
  };
};

export const cancelWorkflow = async (
  workflowStore: WorkflowStore,
  { name, executionId }: WorkflowExecutionRef,
) => {
  const store = workflowStore.open(name);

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

  if (!options.partitionBy) return "*";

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
  const store = options.store.open(options.name);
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

    const created = await store.createExecution(
      executionId,
      {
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
      },
      startOptions.transaction,
    );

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

  // Replay restarts the failed steps at attempt 1 (see WorkflowResumed in history.ts).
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
    getWorkflow<TInput, TResult>(options.store, {
      name: options.name,
      executionId,
    });

  const cancel = (executionId: string) =>
    cancelWorkflow(options.store, { name: options.name, executionId });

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
export { postgresStore } from "./postgres.js";
export { redisStore } from "./redis.js";

export type {
  StepCompensateContext,
  StepCompensateHandler,
  StepContext,
  StepHandler,
  StepOptions,
  StepSnapshot,
  Workflow,
  WorkflowCancelResult,
  WorkflowErrorClass,
  WorkflowExecution,
  WorkflowExecutionRef,
  WorkflowFailContext,
  WorkflowHandlerContext,
  WorkflowHooks,
  WorkflowListItem,
  WorkflowListOptions,
  WorkflowOptions,
  WorkflowRetryBackoff,
  WorkflowStartOptions,
  WorkflowStartResult,
  WorkflowStartSyncOptions,
  WorkflowStartSyncResult,
  WorkflowStartSyncStatus,
  WorkflowStatus,
  WorkflowStepErrorContext,
  WorkflowStepErrorRecord,
  WorkflowStepRetryContext,
  WorkflowStore,
  WorkflowTransaction,
} from "./types.js";
