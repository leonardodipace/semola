import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  defineWorkflow,
  listWorkflows,
  NonRetryableStepError,
  NotFoundError,
  type Workflow,
} from "./index.js";
import { beforeCommit, storeHarnesses } from "./integration-helpers.js";

const sleep = (ms: number) => Bun.sleep(ms);

const waitFor = async (
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
) => {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const satisfied = await predicate();

    if (satisfied) return;

    await sleep(5);
  }

  throw new Error("waitFor timeout");
};

const waitStatus = async <TInput, TResult>(
  wf: Workflow<TInput, TResult>,
  executionId: string,
  status: string,
  timeoutMs = 3000,
) => {
  await waitFor(async () => {
    const execution = await wf.get(executionId);
    return execution.status === status;
  }, timeoutMs);

  return wf.get(executionId);
};

const fast = {
  pollInterval: 10,
  // Headroom so a slow store round trip never expires a lease mid-step.
  lockTTL: 1000,
  retryBackoff: { baseDelay: 10, multiplier: 2, maxDelay: 40 },
};

describe.each(
  storeHarnesses(),
)("workflow compensate adversarial ($kind)", (harness) => {
  beforeEach(harness.reset);
  afterEach(harness.close);

  test("LIFO unwinds four compensated steps newest-first", async () => {
    const store = harness.createStore();
    const order: string[] = [];

    const wf = defineWorkflow({
      name: `adv-lifo4-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        for (const n of [1, 2, 3, 4]) {
          await step(
            `s${n}`,
            async () => {
              order.push(`fwd:${n}`);
              return { n };
            },
            {
              compensate: async ({ result }) => {
                order.push(`comp:${result?.n}`);
              },
            },
          );
        }

        await step("boom", async ({ fail }) => {
          fail(new Error("done"));
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("done");
    expect(order).toEqual([
      "fwd:1",
      "fwd:2",
      "fwd:3",
      "fwd:4",
      "comp:4",
      "comp:3",
      "comp:2",
      "comp:1",
    ]);

    await wf.stop();
  });

  test("LIFO with three compensated steps and mixed skip", async () => {
    const store = harness.createStore();
    const order: string[] = [];

    const wf = defineWorkflow({
      name: `adv-lifo3-mix-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return "A";
          },
          {
            compensate: async () => {
              order.push("undo-a");
            },
          },
        );

        await step("b-no-comp", async () => {
          order.push("b");
          return "B";
        });

        await step(
          "c",
          async () => {
            order.push("c");
            return "C";
          },
          {
            compensate: async () => {
              order.push("undo-c");
            },
          },
        );

        await step(
          "d",
          async () => {
            order.push("d");
            return "D";
          },
          {
            compensate: async () => {
              order.push("undo-d");
            },
          },
        );

        throw new Error("explode");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");

    expect(order).toEqual(["a", "b", "c", "d", "undo-d", "undo-c", "undo-a"]);

    await wf.stop();
  });

  test("a failing step's own compensate runs first with completed false", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    const seen: { completed: boolean; result: unknown }[] = [];

    const wf = defineWorkflow({
      name: `adv-fail-fwd-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "ok",
          async () => {
            order.push("ok");
            return "ok";
          },
          {
            compensate: async ({ completed, result }) => {
              order.push("undo-ok");
              seen.push({ completed, result });
            },
          },
        );

        await step(
          "fragile",
          async () => {
            order.push("fragile");
            throw new Error("fragile boom");
          },
          {
            compensate: async ({ completed, result }) => {
              order.push("undo-fragile");
              seen.push({ completed, result });
            },
          },
        );
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("fragile boom");
    expect(order).toEqual(["ok", "fragile", "undo-fragile", "undo-ok"]);
    expect(seen).toEqual([
      { completed: false, result: undefined },
      { completed: true, result: "ok" },
    ]);

    await wf.stop();
  });

  test("a never-started step is not undone", async () => {
    const store = harness.createStore();
    const order: string[] = [];

    const wf = defineWorkflow({
      name: `adv-never-started-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("a", async () => order.push("a"), {
          compensate: async () => {
            order.push("undo-a");
          },
        });

        await step("b", async () => {
          throw new Error("b failed");
        });

        await step("c", async () => order.push("c"), {
          compensate: async () => {
            order.push("undo-c");
          },
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("b failed");
    expect(order).toEqual(["a", "undo-a"]);

    await wf.stop();
  });

  test("cancel during forward retry backoff compensates completed prior step", async () => {
    const store = harness.createStore();
    const order: string[] = [];

    const wf = defineWorkflow({
      name: `adv-cancel-backoff-${crypto.randomUUID()}`,
      store,
      pollInterval: 5,
      lockTTL: 200,
      retries: 5,
      retryBackoff: { baseDelay: 10_000, multiplier: 1, maxDelay: 10_000 },
      handler: async ({ step }) => {
        await step(
          "prior",
          async () => {
            order.push("prior");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-prior");
            },
          },
        );

        await step("flaky", async () => {
          order.push("flaky");
          throw new Error("again");
        });
      },
    });

    const { executionId } = await wf.start({});

    await waitFor(() => order.includes("flaky"));
    await wf.cancel(executionId);

    await waitStatus(wf, executionId, "cancelled");

    expect(order).toContain("undo-prior");

    await wf.stop();
  });

  test("compensate retries:0 fails on first compensate error", async () => {
    const store = harness.createStore();
    let attempts = 0;

    const wf = defineWorkflow({
      name: `adv-comp-r0-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("create", async () => ({ id: 1 }), {
          compensate: async () => {
            attempts++;
            throw new Error("undo fail");
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("later fail"));
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(attempts).toBe(1);
    expect(execution.error).toBe("later fail");
    expect(execution.compensationError).toBe("undo fail");

    await wf.stop();
  });

  test("compensate default retries means four attempts then compensation error", async () => {
    const store = harness.createStore();
    let attempts = 0;

    const wf = defineWorkflow({
      name: `adv-comp-default-${crypto.randomUUID()}`,
      store,
      pollInterval: 5,
      lockTTL: 200,
      retryBackoff: { baseDelay: 5, multiplier: 1, maxDelay: 5 },
      handler: async ({ step }) => {
        await step("create", async () => ({ id: 1 }), {
          compensate: async () => {
            attempts++;
            throw new Error("always undo fail");
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("later fail"));
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed", 8000);

    expect(attempts).toBe(4);
    expect(execution.error).toBe("later fail");
    expect(execution.compensationError).toBe("always undo fail");

    await wf.stop();
  });

  test("thrown NonRetryableStepError in compensate skips retries", async () => {
    const store = harness.createStore();
    let attempts = 0;

    const wf = defineWorkflow({
      name: `adv-comp-nre-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 3,
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            attempts++;
            throw new NonRetryableStepError("hard undo");
          },
        });

        throw new Error("forward fail");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(attempts).toBe(1);
    expect(execution.error).toBe("forward fail");
    expect(execution.errorName).toBe("Error");
    expect(execution.compensationError).toBe("hard undo");
    expect(execution.compensationErrorName).toBe("NonRetryableStepError");

    await wf.stop();
  });

  test("listWorkflows includes compensating status", async () => {
    const store = harness.createStore();
    let hang = true;
    const name = `adv-list-comp-${crypto.randomUUID()}`;

    const wf = defineWorkflow({
      name,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            while (hang) {
              await sleep(10);
            }
          },
        });

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "compensating");

    const listed = await listWorkflows(store, {
      name,
      status: "compensating",
    });

    expect(listed.some((item) => item.id === executionId)).toBe(true);

    hang = false;
    await waitStatus(wf, executionId, "failed");
    await wf.stop();
  });

  test("resume rejected while status is compensating", async () => {
    const store = harness.createStore();
    let hang = true;

    const wf = defineWorkflow({
      name: `adv-resume-comping-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            while (hang) {
              await sleep(10);
            }
          },
        });

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "compensating");

    await expect(wf.resume(executionId)).rejects.toThrow(
      "cannot be resumed after compensation",
    );

    hang = false;
    await waitStatus(wf, executionId, "failed");
    await wf.stop();
  });

  test("resume allowed when completed steps had no compensate option", async () => {
    const store = harness.createStore();
    let attempts = 0;

    const wf = defineWorkflow({
      name: `adv-resume-no-opt-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("prior", async () => "cached");

        const value = await step("once", async () => {
          attempts++;

          if (attempts === 1) throw new Error("boom");

          return "ok";
        });

        return value;
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");

    await wf.resume(executionId);
    const execution = await waitStatus(wf, executionId, "completed");

    expect(execution.result).toBe("ok");
    expect(attempts).toBe(2);

    await wf.stop();
  });

  test("onRetry fires for undo retries as undo:<name>", async () => {
    const store = harness.createStore();
    const retrySteps: string[] = [];
    let compensateAttempts = 0;

    const wf = defineWorkflow({
      name: `adv-onretry-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 2,
      hooks: {
        onRetry: ({ stepName }) => {
          retrySteps.push(stepName);
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            compensateAttempts++;

            if (compensateAttempts < 3) {
              throw new Error("busy");
            }
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("later"));
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("later");
    expect(compensateAttempts).toBe(3);
    expect(retrySteps).toEqual(["undo:create", "undo:create"]);
    expect(execution.steps.map((s) => s.name)).toEqual(["create"]);

    await wf.stop();
  });

  test("onError fires for forward fail() before successful compensate unwind", async () => {
    const store = harness.createStore();
    const errors: string[] = [];
    let onCancelCalls = 0;
    let onCompleteCalls = 0;
    let compensateDone = false;

    const wf = defineWorkflow({
      name: `adv-onerror-ok-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      hooks: {
        onError: ({ error }) => {
          errors.push(error.message);
        },
        onCancel: () => {
          onCancelCalls++;
        },
        onComplete: () => {
          onCompleteCalls++;
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            compensateDone = true;
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("original"));
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("original");
    expect(compensateDone).toBe(true);
    expect(errors).toContain("original");
    expect(onCancelCalls).toBe(0);
    expect(onCompleteCalls).toBe(0);

    await wf.stop();
  });

  test("compensate exhausting after forward fail keeps forward error and adds compensation error", async () => {
    const store = harness.createStore();
    const errors: string[] = [];
    const compensateHistories: number[] = [];

    const wf = defineWorkflow({
      name: `adv-onerror-comp-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      hooks: {
        onError: ({ error, stepName, errorHistory }) => {
          errors.push(error.message);

          if (stepName === "undo:create") {
            compensateHistories.push(errorHistory.length);
          }
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            throw new Error("comp err");
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("original"));
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("original");
    expect(execution.compensationError).toBe("comp err");
    expect(errors).toContain("original");
    expect(errors).toContain("comp err");
    expect(compensateHistories).toEqual([1]);

    await wf.stop();
  });

  test("onFail fires after the unwind with the forward error", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    const failures: { error: string; compensationError?: string }[] = [];

    const wf = defineWorkflow({
      name: `adv-onfail-ok-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      hooks: {
        onFail: async ({ executionId, error, compensationError }) => {
          const execution = await wf.get(executionId);
          order.push(`onFail:${execution.status}`);
          failures.push({
            error: error.message,
            compensationError: compensationError?.message,
          });
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            order.push("compensate");
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("original"));
        });
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");
    await waitFor(() => failures.length > 0);

    expect(order).toEqual(["compensate", "onFail:failed"]);
    expect(failures).toEqual([
      { error: "original", compensationError: undefined },
    ]);

    await wf.stop();
  });

  test("onFail reports the undo error as compensationError after a forward fail", async () => {
    const store = harness.createStore();
    const failures: { error: string; compensationError?: string }[] = [];

    const wf = defineWorkflow({
      name: `adv-onfail-comp-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      hooks: {
        onFail: ({ error, compensationError }) => {
          failures.push({
            error: error.message,
            compensationError: compensationError?.message,
          });
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            throw new Error("comp err");
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("original"));
        });
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");
    await waitFor(() => failures.length > 0);

    expect(failures).toEqual([
      { error: "original", compensationError: "comp err" },
    ]);

    await wf.stop();
  });

  test("onFail reports the undo error as error when a cancel-driven unwind fails", async () => {
    const store = harness.createStore();
    const failures: { error: string; compensationError?: string }[] = [];

    const wf = defineWorkflow({
      name: `adv-onfail-cancel-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      hooks: {
        onFail: ({ error, compensationError }) => {
          failures.push({
            error: error.message,
            compensationError: compensationError?.message,
          });
        },
      },
      handler: async ({ step, sleep: durableSleep }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            throw new Error("comp err");
          },
        });

        await durableSleep(50_000);
      },
    });

    const { executionId } = await wf.start({});

    await waitFor(async () => {
      const execution = await wf.get(executionId);
      return execution.steps.some((s) => s.name === "create");
    });

    await wf.cancel(executionId);
    await waitStatus(wf, executionId, "failed");
    await waitFor(() => failures.length > 0);

    expect(failures).toEqual([
      { error: "comp err", compensationError: undefined },
    ]);

    await wf.stop();
  });

  test("onFail reports missing handlers as compensationError beside the forward error", async () => {
    const store = harness.createStore();
    const failures: { error: string; compensationError?: string }[] = [];
    let dropCompensate = false;

    beforeCommit(({ events }) => {
      if (events?.some((event) => event.type === "CompensationStarted")) {
        dropCompensate = true;
      }
    });

    const wf = defineWorkflow({
      name: `adv-onfail-missing-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      hooks: {
        onFail: ({ error, compensationError }) => {
          failures.push({
            error: error.message,
            compensationError: compensationError?.message,
          });
        },
      },
      handler: async ({ step }) => {
        let options: { compensate: () => Promise<void> } | undefined = {
          compensate: async () => {},
        };

        if (dropCompensate) {
          options = undefined;
        }

        await step("a", async () => 1, options);

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");
    await waitFor(() => failures.length > 0);

    expect(failures).toEqual([
      {
        error: "boom",
        compensationError:
          "compensation handlers missing after CompensationStarted",
      },
    ]);

    await wf.stop();
  });

  test("onFail still fires with both errors when retentionTTL 0 deletes the execution", async () => {
    const store = harness.createStore();
    const name = `adv-onfail-gone-${crypto.randomUUID()}`;
    const failures: { error: string; compensationError?: string }[] = [];

    const wf = defineWorkflow({
      name,
      store,
      ...fast,
      retries: 0,
      retentionTTL: 0,
      hooks: {
        onFail: ({ error, compensationError }) => {
          failures.push({
            error: error.message,
            compensationError: compensationError?.message,
          });
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            throw new Error("comp err");
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("original"));
        });
      },
    });

    const { executionId } = await wf.start({});

    await waitFor(() => failures.length > 0);

    expect(failures).toEqual([
      { error: "original", compensationError: "comp err" },
    ]);
    await expect(wf.get(executionId)).rejects.toThrow(NotFoundError);
    expect(await harness.terminalIds(name)).toEqual([]);

    await wf.stop();
  });

  test("an undo error with NUL and a lone surrogate still fails the run with both errors", async () => {
    const store = harness.createStore();
    const failures: string[] = [];

    const wf = defineWorkflow({
      name: `adv-comp-odd-text-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      hooks: {
        onFail: ({ compensationError }) => {
          failures.push(compensationError?.message ?? "");
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            throw new Error("undo\u0000bad \uD800 end");
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("original"));
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    await waitFor(() => failures.length > 0);

    expect(execution.error).toBe("original");
    expect(execution.compensationError).toMatch(/^undo.bad . end$/s);
    expect(failures).toHaveLength(1);

    await wf.stop();
  });

  test("onCancel fires after successful cancel-driven compensate", async () => {
    const store = harness.createStore();
    let onCancelCalls = 0;
    let onErrorCalls = 0;
    let onFailCalls = 0;

    const wf = defineWorkflow({
      name: `adv-oncancel-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      hooks: {
        onCancel: () => {
          onCancelCalls++;
        },
        onError: () => {
          onErrorCalls++;
        },
        onFail: () => {
          onFailCalls++;
        },
      },
      handler: async ({ step, sleep: durableSleep }) => {
        await step("create", async () => 1, {
          compensate: async () => {},
        });

        await durableSleep(50_000);
      },
    });

    const { executionId } = await wf.start({});

    await waitFor(async () => {
      const execution = await wf.get(executionId);
      return execution.steps.some((s) => s.name === "create");
    });

    await wf.cancel(executionId);
    await waitStatus(wf, executionId, "cancelled");

    expect(onCancelCalls).toBe(1);
    expect(onErrorCalls).toBe(0);
    expect(onFailCalls).toBe(0);

    await wf.stop();
  });

  test("compensate receives workflow input and step result", async () => {
    const store = harness.createStore();
    let seenInput: unknown;
    let seenResult: unknown;

    const wf = defineWorkflow<{ userId: string }, void>({
      name: `adv-ctx-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ input, step }) => {
        await step(
          "create",
          async () => ({ accountId: `acc-${input.userId}` }),
          {
            compensate: async ({ input: compInput, result }) => {
              seenInput = compInput;
              seenResult = result;
            },
          },
        );

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({ userId: "u42" });
    await waitStatus(wf, executionId, "failed");

    expect(seenInput).toEqual({ userId: "u42" });
    expect(seenResult).toEqual({ accountId: "acc-u42" });

    await wf.stop();
  });

  test("cancel mid-handler records completed step and compensates", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    let executionId = "";
    let laterRan = false;

    const wf = defineWorkflow({
      name: `adv-mid-handler-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "create",
          async () => {
            order.push("create-start");
            await wf.cancel(executionId);
            order.push("create-end");
            return { id: "x" };
          },
          {
            compensate: async ({ result }) => {
              order.push(`undo:${result?.id}`);
            },
          },
        );

        await step("later", async () => {
          laterRan = true;
        });
      },
    });

    const started = await wf.start({});
    executionId = started.executionId;

    const execution = await waitStatus(wf, executionId, "cancelled");

    expect(execution.steps.some((s) => s.name === "create")).toBe(true);
    expect(execution.steps.some((s) => s.name === "later")).toBe(false);
    expect(order).toContain("create-end");
    expect(order).toContain("undo:x");
    expect(laterRan).toBe(false);

    await wf.stop();
  });
  test("successful compensate unwind keeps original forward error", async () => {
    const store = harness.createStore();

    const wf = defineWorkflow({
      name: `adv-orig-err-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("a", async () => 1, {
          compensate: async () => {},
        });
        await step("b", async () => 2, {
          compensate: async () => {},
        });

        throw new Error("keep me");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("keep me");
    expect(execution.compensationError).toBeNull();
    expect(execution.failedAt).not.toBeNull();
    expect(execution.cancelledAt).toBeNull();

    await wf.stop();
  });

  test("partial compensate success then later compensate fail reports later compensation error", async () => {
    const store = harness.createStore();
    const order: string[] = [];

    const wf = defineWorkflow({
      name: `adv-partial-comp-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");
              throw new Error("a undo fail");
            },
          },
        );

        await step(
          "b",
          async () => {
            order.push("b");
            return 2;
          },
          {
            compensate: async () => {
              order.push("undo-b");
            },
          },
        );

        throw new Error("forward");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(order).toEqual(["a", "b", "undo-b", "undo-a"]);
    expect(execution.error).toBe("forward");
    expect(execution.compensationError).toBe("a undo fail");

    await wf.stop();
  });

  test("void step result reaches compensate as null", async () => {
    const store = harness.createStore();
    let saw: unknown = "unset";

    const wf = defineWorkflow({
      name: `adv-void-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "side",
          async () => {
            return;
          },
          {
            compensate: async ({ result }) => {
              saw = result;
            },
          },
        );

        throw new Error("x");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");

    // undefined is stored as JSON null, so that is what comes back.
    expect(saw).toBeNull();

    await wf.stop();
  });

  test("concurrent cancel race after completed compensate-capable step", async () => {
    const store = harness.createStore();
    const order: string[] = [];

    const wf = defineWorkflow({
      name: `adv-race-cancel-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      concurrency: 2,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");
            },
          },
        );

        await step("b", async () => {
          order.push("b");
          await sleep(30);
          return 2;
        });
      },
    });

    const { executionId } = await wf.start({});

    await waitFor(async () => {
      const execution = await wf.get(executionId);
      return execution.steps.some((s) => s.name === "a");
    });

    await Promise.all([wf.cancel(executionId), wf.cancel(executionId)]);

    await waitStatus(wf, executionId, "cancelled");

    expect(order.filter((x) => x === "undo-a").length).toBe(1);

    await wf.stop();
  });

  test("compensating then terminal failed clears compensating from list active filter", async () => {
    const store = harness.createStore();
    const name = `adv-list-clear-${crypto.randomUUID()}`;

    const wf = defineWorkflow({
      name,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("a", async () => 1, {
          compensate: async () => {},
        });

        throw new Error("x");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");

    const stillComp = await listWorkflows(store, {
      name,
      status: "compensating",
    });

    expect(stillComp.some((item) => item.id === executionId)).toBe(false);

    const failed = await listWorkflows(store, { name, status: "failed" });
    expect(failed.some((item) => item.id === executionId)).toBe(true);

    await wf.stop();
  });

  test("cancel mid-second-step: if handler finishes, that step is completed and compensated", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    let releaseHang: (() => void) | undefined;
    const hangPromise = new Promise<void>((resolve) => {
      releaseHang = resolve;
    });

    const wf = defineWorkflow({
      name: `adv-partial-complete-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "done",
          async () => {
            order.push("done");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-done");
            },
          },
        );

        await step(
          "running",
          async () => {
            order.push("running");
            await hangPromise;
            return 2;
          },
          {
            compensate: async () => {
              order.push("undo-running");
            },
          },
        );
      },
    });

    const { executionId } = await wf.start({});
    await waitFor(() => order.includes("running"));
    await wf.cancel(executionId);
    releaseHang?.();

    await waitStatus(wf, executionId, "cancelled");

    expect(order).toContain("undo-done");
    expect(order).toContain("undo-running");
    expect(order.indexOf("undo-running")).toBeLessThan(
      order.indexOf("undo-done"),
    );

    await wf.stop();
  });

  test("cancel while a step is in flight undoes that step", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    let runningUndo: boolean | undefined;
    let released = false;

    const wf = defineWorkflow({
      name: `adv-abort-incomplete-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "done",
          async () => {
            order.push("done");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-done");
            },
          },
        );

        await step(
          "running",
          async () => {
            order.push("running");

            while (!released) {
              await sleep(10);
            }

            throw new NonRetryableStepError("released");
          },
          {
            compensate: async ({ completed }) => {
              order.push("undo-running");
              runningUndo = completed;
            },
          },
        );
      },
    });

    const { executionId } = await wf.start({});
    await waitFor(() => order.includes("running"));
    await wf.cancel(executionId);
    released = true;

    await waitStatus(wf, executionId, "cancelled");

    expect(order).toEqual(["done", "running", "undo-running", "undo-done"]);
    expect(runningUndo).toBe(false);

    await wf.stop();
  });

  test("sleep between compensated steps still LIFO on failure", async () => {
    const store = harness.createStore();
    const order: string[] = [];

    const wf = defineWorkflow({
      name: `adv-sleep-lifo-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step, sleep: durableSleep }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");
            },
          },
        );

        await durableSleep(20);

        await step(
          "b",
          async () => {
            order.push("b");
            return 2;
          },
          {
            compensate: async () => {
              order.push("undo-b");
            },
          },
        );

        throw new Error("end");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");

    expect(order).toEqual(["a", "b", "undo-b", "undo-a"]);

    await wf.stop();
  });

  test("resume rejected after cancel-driven successful compensate", async () => {
    const store = harness.createStore();

    const wf = defineWorkflow({
      name: `adv-resume-cancel-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step, sleep: durableSleep }) => {
        await step("a", async () => 1, {
          compensate: async () => {},
        });

        await durableSleep(50_000);
      },
    });

    const { executionId } = await wf.start({});

    await waitFor(async () => {
      const execution = await wf.get(executionId);
      return execution.steps.some((s) => s.name === "a");
    });

    await wf.cancel(executionId);
    await waitStatus(wf, executionId, "cancelled");

    await expect(wf.resume(executionId)).rejects.toThrow(
      "cannot be resumed after compensation",
    );

    await wf.stop();
  });

  test("nondeterminism during compensate collect does not partial-unwind", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    let renameSecond = false;

    const wf = defineWorkflow({
      name: `adv-collect-nondet-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");
            },
          },
        );

        let secondName = "b";

        if (renameSecond) {
          secondName = "b-renamed";
        }

        await step(
          secondName,
          async () => {
            order.push("b");
            return 2;
          },
          {
            compensate: async () => {
              order.push("undo-b");
            },
          },
        );

        renameSecond = true;
        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    // The diverged replay is caught before any undo runs.
    expect(execution.error).toBe("boom");
    expect(execution.compensationError).toBe(
      'nondeterminism: step a1 expected "b", got "b-renamed"',
    );
    expect(order).toEqual(["a", "b"]);
    expect(order).not.toContain("undo-a");
    expect(order).not.toContain("undo-b");

    await wf.stop();
  });

  test("early return mid collect does not partial-unwind", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    let shorten = false;

    const wf = defineWorkflow({
      name: `adv-collect-return-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");
            },
          },
        );

        if (shorten) return { ok: true };

        await step(
          "b",
          async () => {
            order.push("b");
            return 2;
          },
          {
            compensate: async () => {
              order.push("undo-b");
            },
          },
        );

        shorten = true;
        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    // The diverged replay is caught before any undo runs.
    expect(execution.error).toBe("boom");
    expect(execution.compensationError).toBe(
      "nondeterminism: historical step a1 was not replayed",
    );
    expect(order).toEqual(["a", "b"]);
    expect(order).not.toContain("undo-a");
    expect(order).not.toContain("undo-b");

    await wf.stop();
  });

  test("handler throw mid collect does not partial-unwind", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    let collectPoison = false;

    const wf = defineWorkflow({
      name: `adv-collect-poison-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");
            },
          },
        );

        if (collectPoison) {
          throw new Error("collect poison");
        }

        await step(
          "b",
          async () => {
            order.push("b");
            return 2;
          },
          {
            compensate: async () => {
              order.push("undo-b");
            },
          },
        );

        collectPoison = true;
        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    // The diverged replay is caught before any undo runs.
    expect(execution.error).toBe("boom");
    expect(execution.compensationError).toBe(
      "nondeterminism: historical step a1 was not replayed",
    );
    expect(order).toEqual(["a", "b"]);
    expect(order).not.toContain("undo-a");
    expect(order).not.toContain("undo-b");

    await wf.stop();
  });

  test("missing compensate handlers after CompensationStarted fail closed", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    let dropCompensate = false;

    // The deploy that drops the handler lands once the unwind is recorded.
    beforeCommit(({ events }) => {
      if (events?.some((event) => event.type === "CompensationStarted")) {
        dropCompensate = true;
      }
    });

    const wf = defineWorkflow({
      name: `adv-missing-comp-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        let options: { compensate: () => Promise<void> } | undefined = {
          compensate: async () => {
            order.push("undo");
          },
        };

        if (dropCompensate) {
          options = undefined;
        }

        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          options,
        );

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("boom");
    expect(execution.compensationError).toBe(
      "compensation handlers missing after CompensationStarted",
    );
    expect(order).toEqual(["a"]);
    expect(order).not.toContain("undo");

    await wf.stop();
  });

  test("missing sibling compensate after partial unwind fail closed", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    let hangB = true;
    let dropA = false;

    const wf = defineWorkflow({
      name: `adv-sibling-missing-comp-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        let aOptions: { compensate: () => Promise<void> } | undefined = {
          compensate: async () => {
            order.push("undo-a");
          },
        };

        if (dropA) {
          aOptions = undefined;
        }

        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          aOptions,
        );

        await step(
          "b",
          async () => {
            order.push("b");
            return 2;
          },
          {
            compensate: async () => {
              order.push("undo-b");

              while (hangB) {
                await sleep(10);
              }
            },
          },
        );

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "compensating");

    await waitFor(() => order.includes("undo-b"));

    dropA = true;
    hangB = false;

    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("boom");
    expect(execution.compensationError).toBe(
      "compensation handlers missing after CompensationStarted",
    );
    expect(order).toEqual(["a", "b", "undo-b"]);
    expect(order).not.toContain("undo-a");

    await wf.stop();
  });

  test("compensate added after CompensationStarted is not run", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    let hangA = true;
    let compensateB = false;

    const wf = defineWorkflow({
      name: `adv-extra-comp-after-start-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");

              while (hangA) {
                await sleep(10);
              }
            },
          },
        );

        let bOptions: { compensate: () => Promise<void> } | undefined;

        if (compensateB) {
          bOptions = {
            compensate: async () => {
              order.push("undo-b");
            },
          };
        }

        await step(
          "b",
          async () => {
            order.push("b");
            return 2;
          },
          bOptions,
        );

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "compensating");
    await waitFor(() => order.includes("undo-a"));

    compensateB = true;
    hangA = false;

    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("boom");
    expect(order).toEqual(["a", "b", "undo-a"]);
    expect(order).not.toContain("undo-b");

    await wf.stop();
  });

  test("corrupt CompensationStarted.stepIds with phantom id fails closed", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    let hang = true;
    const name = `adv-phantom-stepids-${crypto.randomUUID()}`;

    const wf = defineWorkflow({
      name,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");

              while (hang) {
                await sleep(10);
              }
            },
          },
        );

        throw new Error("boom");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "compensating");
    await waitFor(() => order.includes("undo-a"));

    const raw = await store.open(name).loadHistory(executionId);
    const rewritten: string[] = [];

    for (const entry of raw) {
      const event = JSON.parse(entry) as { type: string; stepIds?: string[] };

      if (event.type === "CompensationStarted") {
        event.stepIds = ["ghost99"];
      }

      rewritten.push(JSON.stringify(event));
    }

    await harness.rewriteHistory(name, executionId, rewritten);

    // History has one writer per lease: the current holder never re-reads
    // it, so hand the corrupted history to the next lease holder.
    await harness.expireLeases();
    hang = false;

    const execution = await waitStatus(wf, executionId, "failed");

    expect(execution.error).toBe("boom");
    expect(execution.compensationError).toBe(
      "compensation handlers missing after CompensationStarted",
    );

    await wf.stop();
  });

  test("corrupt StepCompleted result before collect skips partial unwind", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    const name = `adv-corrupt-result-${crypto.randomUUID()}`;
    let gateEntered = false;
    let releaseFail: (() => void) | undefined;
    const failGate = new Promise<void>((resolve) => {
      releaseFail = resolve;
    });

    const wf = defineWorkflow({
      name,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return { id: 1 };
          },
          {
            compensate: async () => {
              order.push("undo-a");
            },
          },
        );

        await step(
          "b",
          async () => {
            order.push("b");
            return { id: 2 };
          },
          {
            compensate: async () => {
              order.push("undo-b");
            },
          },
        );

        await step("gate", async ({ fail }) => {
          gateEntered = true;
          await failGate;
          fail(new Error("boom"));
        });
      },
    });

    const { executionId } = await wf.start({});

    // The gate's StepStarted is committed before it runs, so history is
    // quiet while it is rewritten below.
    await waitFor(() => gateEntered);

    const raw = await store.open(name).loadHistory(executionId);
    const rewritten: string[] = [];

    for (const entry of raw) {
      const event = JSON.parse(entry) as {
        type: string;
        stepName?: string;
        result?: string;
      };

      if (event.type === "StepCompleted") {
        if (event.stepName === "a") {
          event.result = "{not-json";
        }
      }

      rewritten.push(JSON.stringify(event));
    }

    await harness.rewriteHistory(name, executionId, rewritten);

    // History has one writer per lease: the current holder never re-reads
    // it, so hand the corrupted history to the next lease holder.
    await harness.expireLeases();
    releaseFail?.();

    const execution = await waitStatus(wf, executionId, "failed");

    // The old holder's "boom" is fenced off; the next holder diverges.
    expect(execution.error).toBe("Unable to deserialize step a");
    expect(order).not.toContain("undo-a");
    expect(order).not.toContain("undo-b");

    await wf.stop();
  });

  test("delete StepCompleted event before collect skips partial unwind", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    const name = `adv-missing-result-${crypto.randomUUID()}`;

    const wf = defineWorkflow({
      name,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step, sleep: durableSleep }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");
            },
          },
        );

        await step(
          "b",
          async () => {
            order.push("b");
            return 2;
          },
          {
            compensate: async () => {
              order.push("undo-b");
            },
          },
        );

        await durableSleep(60_000);
      },
    });

    const { executionId } = await wf.start({});

    await waitFor(async () => {
      const execution = await wf.get(executionId);
      return execution.steps.length === 2;
    });
    // Durable sleep holds no lease, so the next lease holder loads this.
    await waitFor(async () => {
      const held = await harness.heldLeases();
      return !held.includes(executionId);
    });

    const raw = await store.open(name).loadHistory(executionId);
    const rewritten: string[] = [];

    for (const entry of raw) {
      const event = JSON.parse(entry) as {
        type: string;
        stepName?: string;
      };

      if (event.type === "StepCompleted") {
        if (event.stepName === "a") {
          continue;
        }
      }

      rewritten.push(JSON.stringify(event));
    }

    await harness.rewriteHistory(name, executionId, rewritten);

    // Cancel goes straight to compensation collect without replaying steps.
    await wf.cancel(executionId);

    const execution = await waitStatus(wf, executionId, "failed");

    expect(order).not.toContain("undo-a");
    expect(order).not.toContain("undo-b");
    expect(execution.error).toMatch(/^nondeterminism: /);

    await wf.stop();
  });

  test("cancel during compensate retry backoff still ends failed with both errors", async () => {
    const store = harness.createStore();
    let attempts = 0;
    let onCancelCalls = 0;

    const wf = defineWorkflow({
      name: `adv-cancel-comp-backoff-${crypto.randomUUID()}`,
      store,
      pollInterval: 5,
      lockTTL: 200,
      retries: 2,
      retryBackoff: { baseDelay: 50, multiplier: 1, maxDelay: 50 },
      hooks: {
        onCancel: () => {
          onCancelCalls++;
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            attempts++;
            throw new Error("undo busy");
          },
        });

        throw new Error("forward");
      },
    });

    const { executionId } = await wf.start({});

    await waitFor(() => attempts >= 1);
    await wf.cancel(executionId);

    const execution = await waitStatus(wf, executionId, "failed", 8000);

    expect(attempts).toBe(3);
    expect(execution.error).toBe("forward");
    expect(execution.compensationError).toBe("undo busy");
    expect(onCancelCalls).toBe(0);

    await wf.stop();
  });

  test("cancel races with forward fail near hang step", async () => {
    const store = harness.createStore();
    const order: string[] = [];
    let releaseHang: (() => void) | undefined;
    const hangPromise = new Promise<void>((resolve) => {
      releaseHang = resolve;
    });

    const wf = defineWorkflow({
      name: `adv-cancel-fail-race-${crypto.randomUUID()}`,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step(
          "a",
          async () => {
            order.push("a");
            return 1;
          },
          {
            compensate: async () => {
              order.push("undo-a");
            },
          },
        );

        await step("hang", async ({ fail }) => {
          order.push("hang");
          await hangPromise;
          fail(new Error("race fail"));
        });
      },
    });

    const { executionId } = await wf.start({});
    await waitFor(() => order.includes("hang"));

    await Promise.all([
      wf.cancel(executionId),
      Promise.resolve(releaseHang?.()),
    ]);

    const execution = await waitFor(async () => {
      const current = await wf.get(executionId);
      return current.status === "cancelled" || current.status === "failed";
    }).then(() => wf.get(executionId));

    expect(["cancelled", "failed"]).toContain(execution.status);
    expect(order).toContain("undo-a");
    expect(order.filter((x) => x === "undo-a").length).toBe(1);

    await wf.stop();
  });

  test("rows written before compensationError existed read it as null", async () => {
    const store = harness.createStore();
    const name = `adv-comp-oldrow-${crypto.randomUUID()}`;

    const wf = defineWorkflow({
      name,
      store,
      ...fast,
      retries: 0,
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            throw new Error("undo fail");
          },
        });

        throw new Error("forward fail");
      },
    });

    const { executionId } = await wf.start({});
    await waitStatus(wf, executionId, "failed");

    await harness.deleteMetaField(name, executionId, "compensationError");
    await harness.deleteMetaField(name, executionId, "compensationErrorName");

    const stripped = await wf.get(executionId);

    expect(stripped.error).toBe("forward fail");
    expect(stripped.compensationError).toBeNull();
    expect(stripped.compensationErrorName).toBeNull();

    await harness.deleteMetaField(name, executionId, "originalErrorName");

    const noName = await wf.get(executionId);

    expect(noName.error).toBe("forward fail");
    expect(noName.errorName).toBe("Error");

    await wf.stop();
  });

  test("onError errorHistory lists each failed undo attempt", async () => {
    const store = harness.createStore();
    const histories: string[][] = [];
    let attempts = 0;

    const wf = defineWorkflow({
      name: `adv-onerror-hist-${crypto.randomUUID()}`,
      store,
      pollInterval: 5,
      lockTTL: 200,
      retries: 2,
      retryBackoff: { baseDelay: 5, multiplier: 1, maxDelay: 5 },
      hooks: {
        onError: ({ stepName, errorHistory }) => {
          if (stepName === "undo:create") {
            histories.push(errorHistory.map((entry) => entry.error));
          }
        },
      },
      handler: async ({ step }) => {
        await step("create", async () => 1, {
          compensate: async () => {
            attempts++;
            throw new Error(`undo fail ${attempts}`);
          },
        });

        await step("later", async ({ fail }) => {
          fail(new Error("original"));
        });
      },
    });

    const { executionId } = await wf.start({});
    const execution = await waitStatus(wf, executionId, "failed", 8000);

    expect(attempts).toBe(3);
    expect(execution.error).toBe("original");
    expect(execution.compensationError).toBe("undo fail 3");
    expect(histories.length).toBe(1);
    expect(histories[0]).toEqual(["undo fail 1", "undo fail 2", "undo fail 3"]);

    await wf.stop();
  });
});
