import { mightThrow } from "../errors/index.js";
import { WorkflowStoreError } from "./errors.js";
import { toJson } from "./json.js";
import type {
  CommitInput,
  ExecutionStore,
  HistoryEvent,
  LeaseInput,
  ReleaseLeaseInput,
  StoreTarget,
  WorkflowListOptions,
  WorkflowMeta,
  WorkflowStore,
  WorkflowStoreSpec,
  WorkflowTransaction,
} from "./types.js";

const DEFAULT_CAPACITY_KEY = "*";

const guarded = async <T>(
  ready: () => Promise<void>,
  failure: string,
  work: () => Promise<T>,
) => {
  await ready();

  const [error, result] = await mightThrow(work());

  if (error) {
    throw new WorkflowStoreError(`${failure}: ${error.message}`);
  }

  return result as T;
};

const serializeEvent = (event: HistoryEvent, executionId: string) =>
  toJson(event, `history event for ${executionId}`);

export class SpecExecutionStore<TClient> implements ExecutionStore {
  private target: StoreTarget<TClient>;

  public constructor(
    private spec: WorkflowStoreSpec<TClient>,
    client: TClient,
    name: string,
    private ready: () => Promise<void>,
  ) {
    this.target = { client, name };
  }

  public async commit(input: CommitInput) {
    const { executionId, events = [], retention } = input;
    const payloads = events.map((event) => serializeEvent(event, executionId));
    let cappedRetention = retention;

    // Stores take whole ms, and a huge TTL would overflow them.
    if (retention?.ttlMs !== undefined) {
      cappedRetention = {
        ...retention,
        ttlMs: Math.min(Math.ceil(retention.ttlMs), Number.MAX_SAFE_INTEGER),
      };
    }

    return guarded(this.ready, `Unable to commit ${executionId}`, () =>
      this.spec.commit(this.target, {
        ...input,
        payloads,
        capacityKey: input.capacityKey ?? DEFAULT_CAPACITY_KEY,
        retention: cappedRetention,
      }),
    );
  }

  public async requestCancel(executionId: string) {
    return guarded(
      this.ready,
      `Unable to cancel execution ${executionId}`,
      () => this.spec.requestCancel(this.target, executionId),
    );
  }

  public async loadHistory(executionId: string) {
    return guarded(
      this.ready,
      `Unable to load history for ${executionId}`,
      () => this.spec.loadHistory(this.target, executionId),
    );
  }

  public async createExecution(
    executionId: string,
    fields: WorkflowMeta,
    transaction?: WorkflowTransaction,
  ) {
    if (transaction) {
      if (!this.spec.supportsTransactions) {
        throw new WorkflowStoreError(
          "this workflow store cannot start inside a transaction",
        );
      }
    }

    const started = serializeEvent(
      { type: "WorkflowStarted", timestamp: Number(fields.createdAt) },
      executionId,
    );

    return guarded(
      this.ready,
      `Unable to create execution ${executionId}`,
      () =>
        this.spec.createExecution(
          this.target,
          executionId,
          fields,
          started,
          transaction,
        ),
    );
  }

  public async getMeta(executionId: string) {
    return guarded(this.ready, `Unable to read meta for ${executionId}`, () =>
      this.spec.getMeta(this.target, executionId),
    );
  }

  public async claimDue(token: string, ttlMs: number) {
    return guarded(this.ready, "Unable to claim a due execution", () =>
      this.spec.claimDue(this.target, token, ttlMs),
    );
  }

  public async extendLease(input: LeaseInput) {
    const capacityKey = input.capacityKey ?? DEFAULT_CAPACITY_KEY;

    return guarded(
      this.ready,
      `Unable to extend lease for ${input.executionId}`,
      () => this.spec.extendLease(this.target, { ...input, capacityKey }),
    );
  }

  public async releaseLease(input: ReleaseLeaseInput) {
    const capacityKey = input.capacityKey ?? DEFAULT_CAPACITY_KEY;

    return guarded(
      this.ready,
      `Unable to release lease for ${input.executionId}`,
      () => this.spec.releaseLease(this.target, { ...input, capacityKey }),
    );
  }

  public async acquireCapacity(
    capacityKey: string,
    executionId: string,
    limit: number,
    ttlMs: number,
  ) {
    return guarded(
      this.ready,
      `Unable to acquire capacity ${capacityKey}`,
      () =>
        this.spec.acquireCapacity(
          this.target,
          capacityKey,
          executionId,
          limit,
          ttlMs,
        ),
    );
  }

  public async resumeExecution(executionId: string) {
    const now = Date.now();
    const resumed = serializeEvent(
      { type: "WorkflowResumed", timestamp: now },
      executionId,
    );

    return guarded(
      this.ready,
      `Unable to resume execution ${executionId}`,
      () => this.spec.resumeExecution(this.target, executionId, resumed, now),
    );
  }

  public async trimTerminal(max: number) {
    return guarded(this.ready, "Unable to trim terminal executions", () =>
      this.spec.trimTerminal(this.target, max),
    );
  }
}

export const createWorkflowStore = <TClient>(
  spec: WorkflowStoreSpec<TClient>,
  client: TClient,
): WorkflowStore => {
  let prepared: Promise<void> | undefined;

  const ready = async () => {
    if (!spec.prepare) return;

    prepared ??= spec.prepare(client);

    const attempt = prepared;
    const [error] = await mightThrow(attempt);

    if (error) {
      // Only the failed attempt is cleared, not a retry started meanwhile.
      if (prepared === attempt) prepared = undefined;

      throw new WorkflowStoreError(
        `Unable to prepare workflow store: ${error.message}`,
      );
    }
  };

  return {
    open: (name) => new SpecExecutionStore(spec, client, name, ready),
    list: (options: WorkflowListOptions = {}) =>
      guarded(ready, "Unable to list workflow executions", () =>
        spec.list(client, options),
      ),
  };
};
