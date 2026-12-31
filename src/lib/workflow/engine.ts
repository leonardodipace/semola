import { setTimeout as delay } from "node:timers/promises";
import { mightThrow, mightThrowSync } from "../errors/index.js";
import {
  NonRetryableStepError,
  Paused,
  SerializationError,
  WorkflowStoreError,
} from "./errors.js";
import {
  applyHistoryEvent,
  emptyHistoryView,
  parseHistory,
  undoStepId,
} from "./history.js";
import { fromJson, toJson } from "./json.js";
import type { WorkflowStore } from "./store.js";
import type {
  AdvanceInput,
  BackoffDelayInput,
  CancelExecutionInput,
  CollectErrorHistoryInput,
  CommitRetention,
  CommitTerminalInput,
  CompensationItem,
  CompleteExecutionInput,
  ExecuteStepInput,
  FailExecutionInput,
  FinishCompensationInput,
  HandleStepFailureInput,
  HistoryEvent,
  LeaseRun,
  NextStepTarget,
  Replay,
  RestoreFailure,
  RetryPolicy,
  RunCommitInput,
  StepCompensateHandler,
  StepHandler,
  StepState,
  TerminalDecision,
  WaitingDecision,
  WorkflowDecision,
  WorkflowFailContext,
  WorkflowFailure,
  WorkflowMeta,
  WorkflowOptions,
  WorkflowStepErrorRecord,
} from "./types.js";

const DEFAULT_RETRIES = 3;
const DEFAULT_LOCK_TTL = 300_000;
const DEFAULT_RETENTION_TTL = 86_400_000;
const DEFAULT_CONCURRENCY = 1;
const DEFAULT_POLL_INTERVAL = 100;
const DEFAULT_RETRY_BASE = 1000;
const DEFAULT_RETRY_MULTIPLIER = 2;
const DEFAULT_RETRY_MAX = 30_000;
const HEARTBEAT_RATIO = 0.4;
const GLOBAL_CAPACITY_KEY = "*";

const plainError: RestoreFailure = ({ name, message }) =>
  Object.assign(new Error(message), { name });

const nonRetryableViaFail = new WeakSet<Error>();

const failWith = (error: Error): never => {
  nonRetryableViaFail.add(error);
  throw error;
};

const isNonRetryableStepError = (error: Error) => {
  if (error instanceof NonRetryableStepError) return true;
  if (nonRetryableViaFail.has(error)) return true;
  return false;
};

const isTerminalStatus = (status: string) => {
  if (status === "completed") return true;
  if (status === "failed") return true;
  if (status === "cancelled") return true;

  return false;
};

const runHook = async (fn: (() => void | Promise<void>) | undefined) => {
  if (!fn) return;

  // Defer so sync throws become rejections that mightThrow can swallow.
  await mightThrow(Promise.resolve().then(() => fn()));
};

const backoffDelay = (input: BackoffDelayInput) => {
  const { attempt, base, multiplier, max } = input;

  return Math.min(base * multiplier ** (attempt - 1), max);
};

const invalidSleepDelay = (ms: number) => {
  if (!Number.isFinite(ms) || ms < 0) {
    return new Error("sleep(ms) requires a non-negative finite number");
  }

  return null;
};

const stepNameMismatch = (
  stepId: string,
  expected: string | undefined,
  actual: string,
) => {
  if (expected === undefined) return null;
  if (expected === actual) return null;

  return new Error(
    `nondeterminism: step ${stepId} expected "${expected}", got "${actual}"`,
  );
};

const timerDelayMismatch = (
  timerId: string,
  expected: number | undefined,
  actual: number,
) => {
  if (expected === undefined) return null;
  if (expected === actual) return null;

  return new Error(
    `nondeterminism: timer ${timerId} expected delay ${expected}, got ${actual}`,
  );
};

const stepIdOf = (event: HistoryEvent) => {
  if (event.type === "StepStarted") return event.stepId;
  if (event.type === "StepCompleted") return event.stepId;
  if (event.type === "StepFailed") return event.stepId;

  return undefined;
};

// Ends at the latest resume, where attempts restart.
const stepTimeline = (events: HistoryEvent[]) => {
  const current = events[events.length - 1];

  if (!current) return {};

  const stepId = stepIdOf(current);

  if (stepId === undefined) return {};

  let previous: HistoryEvent | undefined;
  let stepStartedAt: number | undefined;
  let stepAttempt: number | undefined;
  let stepFirstStartedAt: number | undefined;

  for (let i = events.length - 2; i >= 0; i--) {
    const event = events[i];

    if (!event) continue;
    if (event.type === "WorkflowResumed") break;
    if (stepIdOf(event) !== stepId) continue;

    previous ??= event;

    if (event.type !== "StepStarted") continue;

    stepStartedAt ??= event.timestamp;
    stepAttempt ??= event.attempt;
    stepFirstStartedAt = event.timestamp;
  }

  if (current.type !== "StepStarted") {
    return { stepStartedAt, stepFirstStartedAt, stepAttempt };
  }

  // The earlier start recorded no outcome.
  if (previous?.type === "StepStarted") {
    return { interruptedStepStartedAt: previous.timestamp };
  }

  return {};
};

const latestTimestamp = (
  events: HistoryEvent[],
  type: HistoryEvent["type"],
) => {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];

    if (event?.type === type) return event.timestamp;
  }

  return undefined;
};

const failDecision = (
  error: WorkflowFailure,
  now: number,
): WorkflowDecision => ({
  type: "fail",
  error,
  events: [
    {
      type: "WorkflowFailed",
      error: error.message,
      errorName: error.name,
      timestamp: now,
    },
  ],
});

// Next move for a step that has not completed: run it (first attempt, or the
// next one once the backoff has elapsed), wait out the backoff, or fail with
// its error once retries are spent. Forward and undo steps share this.
const nextStep = (
  state: StepState | undefined,
  step: NextStepTarget,
  policy: RetryPolicy,
): WorkflowDecision => {
  const { now, retries, backoff } = policy;

  if (state?.status === "started") {
    return { type: "runStep", ...step, attempt: state.attempt };
  }

  let attempt = 1;

  if (state?.status === "failed") {
    if (!state.retryable || state.attempt > retries) {
      return failDecision(state.error, now);
    }

    const retryAt = state.failedAt + backoff(state.attempt);

    if (now < retryAt) return { type: "waiting", until: retryAt };

    attempt = state.attempt + 1;
  }

  return { type: "runStep", ...step, attempt };
};

// Replays the workflow function against history once: decides the next move
// and collects the undo handler of every started step, in start order.
const advance = async <TInput, TResult>(
  input: AdvanceInput<TInput, TResult>,
): Promise<Replay> => {
  const { options, view, executionId, retries, backoff } = input;
  const { cancelRequested, input: workflowInput } = input;
  const now = Date.now();
  const policy = { now, retries, backoff };
  const consumed = {
    steps: new Set<string>(),
    timers: new Set<string>(),
  };
  const undo: CompensationItem[] = [];

  let decision: WorkflowDecision | null = null;
  let fatal: Error | undefined;
  let stepSeq = 0;
  let timerSeq = 0;
  // A replay that diverges from history fails the run without an unwind:
  // undo handlers collected from it cannot be trusted.
  const diverged = (error: Error): never => {
    fatal ??= error;
    throw error;
  };

  const [handlerError, result] = await mightThrow(
    Promise.resolve().then(() =>
      options.handler({
        input: workflowInput,
        executionId,
        signal: input.signal,
        step: async (name, handler, stepOptions) => {
          const stepId = `a${stepSeq++}`;
          consumed.steps.add(stepId);

          const state = view.steps.get(stepId);
          const nameError = stepNameMismatch(stepId, state?.stepName, name);

          if (nameError) diverged(nameError);

          let outcome: CompensationItem["outcome"] = {
            completed: false,
            result: undefined,
          };

          if (state?.status === "completed") {
            const [parseError, parsed] = mightThrowSync(() =>
              fromJson(state.result, `step ${name}`),
            );

            if (parseError) diverged(parseError);

            outcome = { completed: true, result: parsed };
          }

          // A started step's undo is queued whatever its outcome.
          if (stepOptions?.compensate && view.started.has(stepId)) {
            undo.push({
              stepId,
              stepName: name,
              compensate: stepOptions.compensate as StepCompensateHandler<
                unknown,
                unknown
              >,
              outcome,
            });
          }

          if (outcome.completed) return outcome.result as never;

          if (decision) {
            throw new Paused();
          }

          decision = nextStep(
            state,
            {
              stepId,
              stepName: name,
              handler: handler as StepHandler<unknown, unknown>,
            },
            policy,
          );
          throw new Paused();
        },
        sleep: async (ms, sleepOptions) => {
          const delayError = invalidSleepDelay(ms);

          if (delayError) throw delayError;

          const timerId = `t${timerSeq++}`;
          consumed.timers.add(timerId);

          const state = view.timers.get(timerId);
          const delayMismatch = timerDelayMismatch(timerId, state?.delayMs, ms);

          if (delayMismatch) diverged(delayMismatch);

          if (state?.status === "fired") return;

          if (decision) {
            throw new Paused();
          }

          // The first lease holder past fireAt records TimerFired, so the
          // timer stays fired whatever later replicas' clocks say.
          if (state?.status === "started") {
            if (now < state.fireAt) {
              decision = {
                type: "waiting",
                until: state.fireAt,
                releaseSlot: sleepOptions?.releaseSlot ?? true,
              };
            } else {
              decision = {
                type: "record",
                events: [{ type: "TimerFired", timerId, timestamp: now }],
              };
            }

            throw new Paused();
          }

          decision = {
            type: "record",
            events: [
              {
                type: "TimerStarted",
                timerId,
                fireAt: now + ms,
                timestamp: now,
              },
            ],
          };

          throw new Paused();
        },
      }),
    ),
  );

  // Terminal events should account for time the handler spent outside steps.
  const settledAt = Date.now();

  // Every recorded step and timer must be replayed; skipping one diverges.
  for (const stepId of view.steps.keys()) {
    if (consumed.steps.has(stepId)) continue;

    fatal ??= new Error(
      `nondeterminism: historical step ${stepId} was not replayed`,
    );
  }

  for (const timerId of view.timers.keys()) {
    if (consumed.timers.has(timerId)) continue;

    fatal ??= new Error(
      `nondeterminism: historical timer ${timerId} was not replayed`,
    );
  }

  if (fatal) {
    return {
      decision: failDecision(fatal, settledAt),
      undo: [],
      fatal,
    };
  }

  // Only cancel() requests end the run. stop() aborts the signal to
  // interrupt handlers but must not write WorkflowCancelled.
  if (cancelRequested) {
    return {
      decision: {
        type: "cancel",
        events: [{ type: "WorkflowCancelled", timestamp: settledAt }],
      },
      undo,
    };
  }

  // A recorded decision wins however the handler ended: user code may catch
  // Paused and return or rethrow something else, which must not complete or
  // fail the run before that step or sleep happens.
  if (decision) return { decision, undo };

  if (handlerError) {
    return { decision: failDecision(handlerError, settledAt), undo };
  }

  const [serializeError, serialized] = mightThrowSync(() =>
    toJson(result as TResult, "result"),
  );

  if (serializeError) {
    return { decision: failDecision(serializeError, settledAt), undo };
  }

  return {
    decision: {
      type: "complete",
      result: serialized,
      events: [
        {
          type: "WorkflowCompleted",
          result: serialized,
          timestamp: settledAt,
        },
      ],
    },
    undo,
  };
};

export class WorkflowEngine<TInput, TResult> {
  private readonly stopping = new AbortController();
  private readonly loops: Promise<void>[] = [];
  private readonly options: WorkflowOptions<TInput, TResult>;
  private readonly store: WorkflowStore;
  private readonly restoreFailure: RestoreFailure;
  private readonly retries: number;
  private readonly lockTTL: number;
  private readonly retentionTTL: number;
  private readonly retentionMax: number | undefined;
  private readonly concurrency: number;
  private readonly pollInterval: number;
  private readonly retryBaseDelay: number;
  private readonly retryMultiplier: number;
  private readonly retryMaxDelay: number;
  // Controllers of the runs in flight in this process, aborted by stop().
  private readonly running = new Set<AbortController>();

  public constructor(
    options: WorkflowOptions<TInput, TResult>,
    store: WorkflowStore,
    restoreFailure = plainError,
  ) {
    this.options = options;
    this.store = store;
    this.restoreFailure = restoreFailure;
    this.retries = options.retries ?? DEFAULT_RETRIES;
    this.lockTTL = options.lockTTL ?? DEFAULT_LOCK_TTL;
    this.retentionTTL = options.retentionTTL ?? DEFAULT_RETENTION_TTL;
    this.retentionMax = options.retentionMax;
    this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;

    if (!(this.retentionTTL >= 0)) {
      throw new WorkflowStoreError(
        "retentionTTL must be a non-negative number",
      );
    }

    if (this.retentionMax !== undefined) {
      if (!Number.isInteger(this.retentionMax)) {
        throw new WorkflowStoreError("retentionMax must be a positive integer");
      }

      if (this.retentionMax < 1) {
        throw new WorkflowStoreError("retentionMax must be a positive integer");
      }
    }

    this.pollInterval = options.pollInterval ?? DEFAULT_POLL_INTERVAL;
    this.retryBaseDelay = options.retryBackoff?.baseDelay ?? DEFAULT_RETRY_BASE;
    this.retryMultiplier =
      options.retryBackoff?.multiplier ?? DEFAULT_RETRY_MULTIPLIER;
    this.retryMaxDelay = options.retryBackoff?.maxDelay ?? DEFAULT_RETRY_MAX;
  }

  public start() {
    for (let i = 0; i < this.concurrency; i++) {
      this.loops.push(this.workflowLoop());
    }
  }

  // Forward handlers are aborted; an undo step uses its own signal, so it
  // finishes before its run exits. Whoever claims the execution next
  // continues an interrupted unwind.
  public async stop() {
    this.stopping.abort();

    for (const controller of this.running) {
      controller.abort();
    }

    await Promise.all(this.loops);
  }

  private async workflowLoop() {
    while (!this.stopping.signal.aborted) {
      const token = crypto.randomUUID();
      const [error, executionId] = await mightThrow(
        this.store.claimDue(token, this.lockTTL),
      );

      if (error || !executionId) {
        // stop() cuts the idle wait short.
        await mightThrow(
          delay(this.pollInterval, undefined, { signal: this.stopping.signal }),
        );
        continue;
      }

      // stop() raced this claim: hand the execution straight back.
      if (this.stopping.signal.aborted) {
        await mightThrow(
          this.store.releaseLease({
            executionId,
            token,
            ttlMs: this.lockTTL,
            dueAt: Date.now(),
          }),
        );
        continue;
      }

      // Each of the `concurrency` pollers runs one execution at a time, so a
      // process never has more than `concurrency` handlers in flight.
      await mightThrow(this.runClaimed(executionId, token));
    }
  }

  private async runClaimed(executionId: string, token: string) {
    const run: LeaseRun<TInput> = {
      token,
      // Placeholder until runExecution parses meta; nothing reads it earlier.
      input: undefined as TInput,
      view: emptyHistoryView(),
      cancelRequested: false,
      controller: new AbortController(),
      lost: false,
    };

    this.running.add(run.controller);
    const heartbeat = this.startHeartbeat(executionId, run);
    const [error] = await mightThrow(this.runExecution(executionId, run));

    clearInterval(heartbeat);

    this.running.delete(run.controller);

    // Without a committed due time the execution is due again after one poll
    // interval (never a hot loop). After an error this worker is still alive,
    // so retry after a short delay instead of waiting out the visibility
    // timeout; if Redis itself is down the release fails and that timeout
    // remains the fallback.
    const retryAt =
      Date.now() + Math.max(this.retryBaseDelay, this.pollInterval);
    const dueAt = error
      ? retryAt
      : (run.dueAt ?? Date.now() + this.pollInterval);

    await this.store.releaseLease({
      executionId,
      token,
      ttlMs: this.lockTTL,
      capacityKey: run.capacityKey,
      dueAt,
    });
  }

  private capacityKey(partitionKey: string) {
    if (!this.options.partitionBy) return GLOBAL_CAPACITY_KEY;

    return partitionKey || GLOBAL_CAPACITY_KEY;
  }

  // Lease-holder write: commits, then applies the events to the in-memory
  // view and picks up a cancel request reported by the same script, so the
  // run never re-reads history while it holds the lease.
  private async commitRun(
    executionId: string,
    run: LeaseRun<TInput>,
    input: RunCommitInput,
  ) {
    const result = await this.store.commit({
      executionId,
      leaseToken: run.token,
      capacityKey: run.capacityKey,
      slotTtlMs: this.lockTTL,
      ...input,
    });

    if (!result.committed) return false;

    if (result.cancelRequested) run.cancelRequested = true;

    for (const event of input.events ?? []) {
      applyHistoryEvent(run.view, event);
      this.emitEvent(executionId, run);
    }

    return true;
  }

  // Not awaited, so a slow telemetry hook shouldn't delay the run.
  private emitEvent(
    executionId: string,
    run: LeaseRun<TInput>,
    claimedAt?: number,
  ) {
    const { events } = run.view;
    const event = events[events.length - 1];

    if (!event) return;

    // History always opens with WorkflowStarted.
    const [first] = events;
    const startedAt = first?.timestamp ?? event.timestamp;

    void runHook(() =>
      this.options.hooks?.onEvent?.({
        workflowName: this.options.name,
        executionId,
        input: run.input,
        startedAt,
        claimedAt,
        resumedAt: latestTimestamp(events, "WorkflowResumed"),
        compensationStartedAt: latestTimestamp(events, "CompensationStarted"),
        ...stepTimeline(events),
        willRetry: this.willRetry(run, event),
        event,
      }),
    );
  }

  // A cancel reported by the same commit means handleStepFailure won't retry.
  private willRetry(run: LeaseRun, event: HistoryEvent) {
    if (event.type !== "StepFailed") return undefined;
    if (!event.retryable) return false;
    if (this.cancelPending(run)) return false;

    return event.attempt <= this.retries;
  }

  private backoff = (attempt: number) =>
    backoffDelay({
      attempt,
      base: this.retryBaseDelay,
      multiplier: this.retryMultiplier,
      max: this.retryMaxDelay,
    });

  // Commits the next due time; it stays in place when the lease is released.
  private async waitUntil(
    executionId: string,
    run: LeaseRun<TInput>,
    wait: WaitingDecision,
  ) {
    const { until, releaseSlot } = wait;
    const committed = await this.commitRun(executionId, run, {
      dueAt: until,
      releaseSlot,
    });

    if (!committed) return false;

    run.dueAt = until;
    return true;
  }

  private async runExecution(executionId: string, run: LeaseRun<TInput>) {
    const meta = await this.store.getMeta(executionId);

    if (!meta) return;
    if (isTerminalStatus(meta.status)) return;

    run.capacityKey = this.capacityKey(meta.partitionKey);

    const admitted = await this.store.acquireCapacity(
      run.capacityKey,
      executionId,
      this.concurrency,
      this.lockTTL,
    );

    if (!admitted) {
      run.dueAt = Date.now() + this.pollInterval;
      return;
    }

    // The only history read for this lease; commitRun keeps it current.
    const history = await this.store.loadHistory(executionId);
    const [loadError] = mightThrowSync(() => {
      run.input = fromJson<TInput>(meta.input, "input");
      run.view = parseHistory(history);
    });

    if (loadError instanceof SerializationError) {
      await this.failUnreadable(executionId, run, loadError);
      return;
    }

    if (loadError) throw loadError;

    run.cancelRequested = Boolean(meta.cancelRequestedAt);
    const { view } = run;

    if (meta.status === "pending") {
      const claimedAt = Date.now();
      const updated = await this.commitRun(executionId, run, {
        fields: { status: "running", updatedAt: String(claimedAt) },
      });

      if (!updated) return;

      // start() and resume() append without a lease; emit their event on claim.
      this.emitEvent(executionId, run, claimedAt);

      if (view.events.length === 1) {
        await runHook(() =>
          this.options.hooks?.onStart?.({
            executionId,
            input: run.input,
          }),
        );
      }
    }

    // Every write below is fenced by the lease in COMMIT, so a lease lost
    // before the heartbeat notices still ends the run at its next commit.
    while (!this.stopping.signal.aborted) {
      if (run.lost) return;

      const replay = await advance({
        options: this.options,
        view,
        input: run.input,
        executionId,
        signal: run.controller.signal,
        retries: this.retries,
        backoff: this.backoff,
        cancelRequested: this.cancelPending(run),
      });

      if (view.compensation) {
        if (!(await this.unwind(executionId, run, replay))) return;

        continue;
      }

      const { decision } = replay;

      if (decision.type === "waiting") {
        if (!(await this.waitUntil(executionId, run, decision))) return;

        // A cancel reported by that commit is handled now, not at wake-up.
        if (!run.cancelRequested) return;

        // That commit overwrote the visibility timeout with `until`; restore
        // it, so a crash mid-unwind comes due after lockTTL, not at `until`.
        const visibleAt = Date.now() + this.lockTTL;

        if (!(await this.commitRun(executionId, run, { dueAt: visibleAt }))) {
          return;
        }

        run.dueAt = undefined;
        continue;
      }

      if (decision.type === "runStep") {
        if (!(await this.executeStep({ executionId, run, ...decision }))) {
          return;
        }

        continue;
      }

      if (decision.type === "record") {
        const { events } = decision;

        if (!(await this.commitRun(executionId, run, { events }))) return;

        continue;
      }

      if (decision.type === "complete") {
        await this.completeExecution({
          executionId,
          events: decision.events,
          result: decision.result,
          run,
        });
        return;
      }

      // Fail or cancel: undo the started steps first when any has a handler.
      if (await this.startUnwind(executionId, run, decision, replay.undo)) {
        continue;
      }

      if (decision.type === "fail") {
        await this.failExecution({
          executionId,
          events: decision.events,
          error: decision.error,
          run,
        });
        return;
      }

      await this.cancelExecution({
        executionId,
        events: decision.events,
        run,
      });
      return;
    }
  }

  // Cancel only interrupts the forward path; an unwind always runs to its end.
  private cancelPending(run: LeaseRun) {
    return run.cancelRequested && !run.view.compensation;
  }

  // The only writer of StepStarted: one event per attempt, written before
  // the handler runs.
  private async executeStep(input: ExecuteStepInput<TInput>) {
    const { executionId, stepId, stepName, attempt, handler, run } = input;
    const { signal } = run.controller;

    const started = await this.commitRun(executionId, run, {
      events: [
        {
          type: "StepStarted",
          stepId,
          stepName,
          attempt,
          timestamp: Date.now(),
        },
      ],
    });

    if (!started) return false;

    // A cancel reported by this write is honored before the handler runs.
    if (this.cancelPending(run)) return true;

    const [handlerError, value] = await mightThrow(
      Promise.resolve().then(() =>
        handler({
          input: run.input,
          signal,
          fail: failWith,
        }),
      ),
    );

    if (run.lost) return false;

    let stepError = handlerError;

    if (!stepError) {
      const [serializeError, serialized] = mightThrowSync(() =>
        toJson(value, `step ${stepName}`),
      );

      // Success is in history before a pending cancel is honored.
      if (!serializeError) {
        return this.commitRun(executionId, run, {
          events: [
            {
              type: "StepCompleted",
              stepId,
              stepName,
              result: serialized,
              timestamp: Date.now(),
            },
          ],
        });
      }

      stepError = new NonRetryableStepError(serializeError.message);
    }

    // Cancel and stop() interrupt forward steps only; an undo step records
    // its failure and retries like any step.
    if (!run.view.compensation) {
      if (run.cancelRequested) return true;

      if (signal.aborted) return false;
    }

    return this.handleStepFailure({
      executionId,
      stepId,
      stepName,
      attempt,
      stepError,
      run,
    });
  }

  private async handleStepFailure(input: HandleStepFailureInput<TInput>) {
    const { executionId, stepId, stepName, attempt, stepError, run } = input;
    const message = stepError.message;
    const retryable = !isNonRetryableStepError(stepError);
    const now = Date.now();

    const errorHistory = this.collectErrorHistory({
      events: run.view.events,
      stepId,
      attempt,
      error: message,
      timestamp: now,
    });

    const appended = await this.commitRun(executionId, run, {
      events: [
        {
          type: "StepFailed",
          stepId,
          stepName,
          error: message,
          errorName: stepError.name,
          retryable,
          attempt,
          timestamp: now,
        },
      ],
    });

    if (!appended) return false;

    // A cancel that arrived during the step is reported by this commit.
    if (this.cancelPending(run)) return true;

    // Either way replay takes over: it waits out the backoff and runs the
    // next attempt, or turns the exhausted step into a failure (or the end
    // of an unwind).
    if (retryable && attempt <= this.retries) {
      const delay = this.backoff(attempt);

      await runHook(() =>
        this.options.hooks?.onRetry?.({
          executionId,
          input: run.input,
          stepName,
          error: message,
          attempt,
          nextRetryDelayMs: delay,
          retriesRemaining: this.retries - attempt + 1,
        }),
      );

      return true;
    }

    await runHook(() =>
      this.options.hooks?.onError?.({
        executionId,
        input: run.input,
        stepName,
        error: stepError,
        totalAttempts: attempt,
        errorHistory,
      }),
    );

    return true;
  }

  // Records the unwind: status `compensating` plus the snapshot of started
  // steps to undo. False when nothing needs undoing or the lease is gone.
  private async startUnwind(
    executionId: string,
    run: LeaseRun<TInput>,
    decision: TerminalDecision,
    undo: CompensationItem[],
  ) {
    if (undo.length === 0) return false;

    const error = decision.type === "fail" ? decision.error : null;
    const now = Date.now();
    const fields: Partial<WorkflowMeta> = {
      status: "compensating",
      updatedAt: String(now),
      unwoundAt: String(now),
    };

    // `error` becomes the undo's error if the unwind fails; startSync and get()
    // report the forward failure from `originalError`.
    if (error) {
      fields.error = error.message;
      fields.errorName = error.name;
      fields.originalError = error.message;
      fields.originalErrorName = error.name;
    }

    return this.commitRun(executionId, run, {
      events: [
        {
          type: "CompensationStarted",
          reason: decision.type === "fail" ? "failed" : "cancelled",
          error: error?.message ?? null,
          errorName: error?.name,
          stepIds: undo.map((item) => item.stepId),
          timestamp: now,
        },
      ],
      fields,
    });
  }

  // Runs the undo of each snapshotted step newest first, as ordinary steps
  // (see undoStepId) with their own retries, then ends the run. Fails
  // closed when a snapshotted handler is gone (for example after a deploy).
  private async unwind(
    executionId: string,
    run: LeaseRun<TInput>,
    replay: Replay,
  ) {
    const { view } = run;
    const phase = view.compensation;

    if (!phase) return false;

    const handlers = new Map(replay.undo.map((item) => [item.stepId, item]));
    const pending = phase.stepIds
      .filter((id) => view.undos.get(id)?.status !== "completed")
      .reverse();
    let error = replay.fatal;

    if (!error && pending.some((id) => !handlers.has(id))) {
      error = new Error(
        "compensation handlers missing after CompensationStarted",
      );
    }

    const item = handlers.get(pending[0] ?? "");

    if (!error && item) {
      const signal = new AbortController().signal;
      const next = nextStep(
        view.undos.get(item.stepId),
        {
          stepId: undoStepId(item.stepId),
          stepName: `undo:${item.stepName}`,
          handler: ({ input, fail }) =>
            item.compensate({ input, fail, signal, ...item.outcome }),
        },
        { now: Date.now(), retries: this.retries, backoff: this.backoff },
      );

      if (next.type === "waiting") {
        await this.waitUntil(executionId, run, next);
        return false;
      }

      if (next.type === "runStep") {
        return this.executeStep({ executionId, run, ...next });
      }

      if (next.type === "fail") error = next.error;
    }

    await this.finishCompensation({
      executionId,
      phase,
      undoError: error,
      run,
    });

    return false;
  }

  private async finishCompensation(input: FinishCompensationInput<TInput>) {
    const { executionId, phase, undoError, run } = input;

    if (!undoError) {
      if (phase.reason === "cancelled") {
        await this.cancelExecution({
          executionId,
          events: [{ type: "WorkflowCancelled", timestamp: Date.now() }],
          run,
        });
        return;
      }
    }

    const failure = undoError ?? phase.error ?? new Error("workflow failed");
    let originalError = null;

    // Mirrors meta.originalError, so onFail reports what startSync returns.
    if (undoError) originalError = phase.error;

    await this.failExecution({
      executionId,
      events: [
        {
          type: "WorkflowFailed",
          error: failure.message,
          errorName: failure.name,
          timestamp: Date.now(),
        },
      ],
      error: failure,
      originalError,
      compensationError: undoError,
      run,
    });
  }

  private collectErrorHistory(input: CollectErrorHistoryInput) {
    const { events, stepId, attempt, error, timestamp } = input;
    const history: WorkflowStepErrorRecord[] = [];
    let afterResume = 0;

    for (let i = 0; i < events.length; i++) {
      if (events[i]?.type !== "WorkflowResumed") continue;

      afterResume = i + 1;
    }

    for (let i = afterResume; i < events.length; i++) {
      const event = events[i];

      if (!event) continue;
      if (event.type !== "StepFailed") continue;
      if (event.stepId !== stepId) continue;

      history.push({
        attempt: event.attempt,
        error: event.error,
        timestamp: event.timestamp,
      });
    }

    const last = history[history.length - 1];

    if (!last) {
      history.push({ attempt, error, timestamp });
      return history;
    }

    if (last.attempt !== attempt) {
      history.push({ attempt, error, timestamp });
    }

    return history;
  }

  private startHeartbeat(executionId: string, run: LeaseRun) {
    const interval = Math.max(50, Math.floor(this.lockTTL * HEARTBEAT_RATIO));

    return setInterval(() => {
      void (async () => {
        const [error, ok] = await mightThrow(
          this.store.extendLease({
            executionId,
            token: run.token,
            ttlMs: this.lockTTL,
            capacityKey: run.capacityKey,
          }),
        );

        if (error || !ok) {
          run.lost = true;
          run.controller.abort();
        }
      })();
    }, interval);
  }

  private retention(endedAt: number) {
    const retention: CommitRetention = {};

    if (Number.isFinite(this.retentionTTL)) {
      retention.ttlMs = this.retentionTTL;
    }

    if (this.retentionMax !== undefined) {
      if (retention.ttlMs !== 0) {
        retention.trackedAt = endedAt;
      }
    }

    return retention;
  }

  // One lease-fenced script appends the terminal event, writes terminal meta,
  // leaves the due set, frees the capacity slot and applies retention.
  private async commitTerminal(input: CommitTerminalInput<TInput>) {
    const { executionId, events, fields, endedAt, run } = input;

    return this.commitRun(executionId, run, {
      events,
      fields: { ...fields, updatedAt: String(endedAt) },
      retention: this.retention(endedAt),
    });
  }

  // retentionMax trimming stays a follow-up call: it is idempotent, and a
  // crash before it only leaves extra terminal rows until the next terminal
  // commit trims them.
  private async trimRetained() {
    if (this.retentionMax === undefined) return;

    await this.store.trimTerminal(this.retentionMax);
  }

  private async completeExecution(input: CompleteExecutionInput<TInput>) {
    const { executionId, events, result, run } = input;
    const now = Date.now();

    const committed = await this.commitTerminal({
      executionId,
      events,
      fields: {
        status: "completed",
        result,
        completedAt: String(now),
        error: "",
        errorName: "",
      },
      endedAt: now,
      run,
    });

    if (!committed) return;

    await runHook(() =>
      this.options.hooks?.onComplete?.({
        executionId,
        input: run.input,
        result: fromJson<TResult>(result, "result"),
      }),
    );

    await this.trimRetained();
  }

  private async failExecution(input: FailExecutionInput<TInput>) {
    const {
      executionId,
      events,
      error,
      originalError,
      compensationError,
      run,
    } = input;
    const now = Date.now();
    const fields: Partial<WorkflowMeta> = {
      status: "failed",
      error: error.message,
      errorName: error.name,
      failedAt: String(now),
    };

    if (compensationError) {
      fields.compensationError = compensationError.message;
      fields.compensationErrorName = compensationError.name;
    }

    const committed = await this.commitTerminal({
      executionId,
      events,
      fields,
      endedAt: now,
      run,
    });

    if (!committed) return;

    const context: WorkflowFailContext<TInput> = {
      executionId,
      input: run.input,
      error: this.restoreFailure(originalError ?? error),
    };

    if (originalError) {
      context.compensationError = this.restoreFailure(error);
    }

    await runHook(() => this.options.hooks?.onFail?.(context));

    await this.trimRetained();
  }

  // Unreadable data fails every claim alike; only meta can record it, no hooks.
  private async failUnreadable(
    executionId: string,
    run: LeaseRun<TInput>,
    error: SerializationError,
  ) {
    const now = Date.now();

    const committed = await this.commitTerminal({
      executionId,
      events: [],
      fields: {
        status: "failed",
        error: error.message,
        errorName: error.name,
        failedAt: String(now),
      },
      endedAt: now,
      run,
    });

    if (!committed) return;

    await this.trimRetained();
  }

  private async cancelExecution(input: CancelExecutionInput<TInput>) {
    const { executionId, events, run } = input;
    const now = Date.now();

    const committed = await this.commitTerminal({
      executionId,
      events,
      fields: {
        status: "cancelled",
        cancelledAt: String(now),
        error: "",
        errorName: "",
      },
      endedAt: now,
      run,
    });

    if (!committed) return;

    await runHook(() =>
      this.options.hooks?.onCancel?.({
        executionId,
        input: run.input,
      }),
    );

    await this.trimRetained();
  }
}
