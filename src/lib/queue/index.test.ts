import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { Queue } from "./index.js";
import { QueueStore } from "./store.js";
import type { ErrorContext, ParseErrorContext, RetryContext } from "./types.js";

type ZMember = { score: number; member: string };

class MockRedisClient {
  private lists = new Map<string, string[]>();
  private zsets = new Map<string, ZMember[]>();
  private shouldFail = false;
  private failDeadLetterLpush = false;
  private failScheduleRetry = false;
  private deadLetterWriteFailures = 0;

  public setShouldFail(value: boolean) {
    this.shouldFail = value;
  }

  public setFailDeadLetterLpush(value: boolean) {
    this.failDeadLetterLpush = value;
  }

  public setFailScheduleRetry(value: boolean) {
    this.failScheduleRetry = value;
  }

  public getDeadLetterWriteFailures() {
    return this.deadLetterWriteFailures;
  }

  public async lpush(key: string, value: string) {
    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

    if (this.failDeadLetterLpush && key.includes(":dead-letter")) {
      this.deadLetterWriteFailures++;
      throw new Error("Redis dead-letter write error");
    }

    if (!this.lists.has(key)) {
      this.lists.set(key, []);
    }

    this.lists.get(key)?.unshift(value);

    return this.lists.get(key)?.length ?? 0;
  }

  public async rpop(key: string) {
    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

    const list = this.lists.get(key);

    if (!list || list.length === 0) {
      return null;
    }

    return list.pop();
  }

  public async send(command: string, args: string[]) {
    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

    if (command === "LPUSH") {
      const [key = "", value = ""] = args;

      return this.lpush(key, value);
    }

    if (command !== "EVAL") {
      throw new Error(`Unsupported command: ${command}`);
    }

    const script = args[0] ?? "";
    const keyCount = Number(args[1] ?? "0");
    const keys = args.slice(2, 2 + keyCount);
    const argv = args.slice(2 + keyCount);

    if (script.includes("RPOP") && script.includes("ZADD")) {
      const payload = await this.rpop(keys[0] ?? "");

      if (!payload) {
        return false;
      }

      this.addZMember(keys[1] ?? "", Number(argv[0]), payload);
      return payload;
    }

    if (script.includes("ZRANGEBYSCORE")) {
      const due = this.firstDueMember(keys[0] ?? "", Number(argv[0]));

      if (!due) {
        return false;
      }

      this.removeZMember(keys[0] ?? "", due);

      if (script.includes("ZADD")) {
        this.addZMember(keys[1] ?? "", Number(argv[1]), due);
        return due;
      }

      await this.lpush(keys[1] ?? "", due);
      return due;
    }

    if (script.includes("ZSCORE")) {
      const isScheduleRetry =
        script.includes("ZADD") && !script.includes("LPUSH");

      if (this.failScheduleRetry && isScheduleRetry) {
        throw new Error("Redis schedule-retry error");
      }

      const scoreArg = script.includes("ZADD")
        ? Number(argv[3])
        : Number(argv[1]);
      const removed = this.removeZMemberIfScore(
        keys[0] ?? "",
        argv[0] ?? "",
        scoreArg,
      );

      if (removed === 0) {
        return 0;
      }

      if (script.includes("ZADD")) {
        this.addZMember(keys[1] ?? "", Number(argv[2]), argv[1] ?? "");
        return 1;
      }

      if (script.includes("LPUSH")) {
        await this.lpush(keys[1] ?? "", argv[0] ?? "");
        return 1;
      }

      return removed;
    }

    throw new Error(`Unhandled EVAL script: ${script.slice(0, 40)}`);
  }

  private addZMember(key: string, score: number, member: string) {
    const rows = this.zsets.get(key) ?? [];
    const index = rows.findIndex((row) => row.member === member);
    if (index >= 0) rows[index] = { score, member };
    else rows.push({ score, member });
    this.zsets.set(key, rows);
  }

  private removeZMember(key: string, member: string) {
    const rows = this.zsets.get(key) ?? [];
    const next = rows.filter((row) => row.member !== member);
    this.zsets.set(key, next);
    return rows.length - next.length;
  }

  private removeZMemberIfScore(key: string, member: string, score: number) {
    const row = (this.zsets.get(key) ?? []).find((e) => e.member === member);
    if (!row) return 0;
    if (row.score !== score) return 0;
    return this.removeZMember(key, member);
  }

  private firstDueMember(key: string, max: number) {
    return (
      (this.zsets.get(key) ?? [])
        .filter((row) => row.score <= max)
        .sort((a, b) => a.score - b.score)[0]?.member ?? null
    );
  }

  public getList(key: string) {
    return this.lists.get(key) ?? [];
  }

  public getZset(key: string) {
    return this.zsets.get(key) ?? [];
  }
}

const createMockRedis = () => {
  return new MockRedisClient();
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const fastRetryBackoff = {
  baseDelay: 1,
  multiplier: 2,
  maxDelay: 10,
};

const fastRetryQueueOptions = {
  retryBackoff: fastRetryBackoff,
  pollInterval: 1,
};

const waitFor = async (predicate: () => boolean, timeoutMs = 2000) => {
  const start = Date.now();

  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");

    await sleep(1);
  }
};

const createGate = () => {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });

  return { opened, open };
};

describe("Queue", () => {
  describe("enqueue", () => {
    test.concurrent("should enqueue a job successfully", async () => {
      const redis = createMockRedis();
      const handler = () => {};
      const queue = new Queue({ name: "test", redis, retries: 3, handler });

      const jobId = await queue.enqueue({ message: "hello" });

      expect(jobId).toBeDefined();
      expect(typeof jobId).toBe("string");

      await queue.stop();
    });

    test.concurrent("should handle Redis connection errors", async () => {
      const redis = createMockRedis();
      const handler = () => {};
      const queue = new Queue({ name: "test", redis, retries: 3, handler });

      redis.setShouldFail(true);

      const promise = queue.enqueue({ message: "hello" });

      await expect(promise).rejects.toMatchObject({
        name: "EnqueueError",
        message: "Unable to enqueue job",
      });

      await queue.stop();
    });

    test.concurrent("should handle serialization errors", async () => {
      const redis = createMockRedis();
      const handler = () => {};
      const queue = new Queue({ name: "test", redis, retries: 3, handler });

      type CircularType = { a: number; self?: CircularType };

      const circular: CircularType = { a: 1 };

      circular.self = circular;

      const promise = queue.enqueue(circular);

      await expect(promise).rejects.toMatchObject({
        name: "SerializationError",
        message: "Unable to serialize job data",
      });

      await queue.stop();
    });

    test.concurrent("rejects visibilityTimeoutMs equal to timeout", () => {
      const redis = createMockRedis();

      expect(() => {
        new Queue({
          name: "test",
          redis,
          handler: () => {},
          timeout: 5_000,
          visibilityTimeoutMs: 5_000,
        });
      }).toThrow("Invalid visibilityTimeoutMs: must be greater than timeout");
    });
  });

  describe("processing", () => {
    test.concurrent("should respect maxRetries limit", async () => {
      const redis = createMockRedis();

      let attempts = 0;

      const handler = () => {
        attempts++;

        throw new Error("Always fails");
      };

      const errorJobs: string[] = [];

      const onError = (context: ErrorContext<{ message: string }>) => {
        errorJobs.push(context.job.id);
      };

      const queue = new Queue({
        name: "test",
        redis,
        retries: 2,
        ...fastRetryQueueOptions,
        handler,
        onError,
      });

      const jobId = await queue.enqueue({ message: "hello" });

      await waitFor(() => errorJobs.length === 1);

      expect(attempts).toBe(3);
      expect(errorJobs).toContain(jobId);

      await queue.stop();
    });

    test.concurrent("should process jobs in FIFO order and call onSuccess for each", async () => {
      const redis = createMockRedis();
      const processed: string[] = [];
      const succeeded: string[] = [];

      const queue = new Queue<{ message: string }>({
        name: "test",
        redis,
        pollInterval: 1,
        handler: (data) => {
          processed.push(data.message);
        },
        onSuccess: (job) => {
          succeeded.push(job.id);
        },
      });

      const ids = [
        await queue.enqueue({ message: "first" }),
        await queue.enqueue({ message: "second" }),
        await queue.enqueue({ message: "third" }),
      ];

      await waitFor(() => succeeded.length === 3);
      await queue.stop();

      expect(processed).toEqual(["first", "second", "third"]);
      expect(succeeded).toEqual(ids);
    });

    test.concurrent("should call onRetry with capped exponential backoff, then onError once", async () => {
      const redis = createMockRedis();
      const calls: string[] = [];
      const retries: RetryContext<{ message: string }>[] = [];
      const errors: ErrorContext<{ message: string }>[] = [];

      const queue = new Queue<{ message: string }>({
        name: "test",
        redis,
        retries: 2,
        pollInterval: 1,
        retryBackoff: { baseDelay: 1, multiplier: 3, maxDelay: 2 },
        handler: () => {
          throw new Error("always fails");
        },
        onRetry: (context) => {
          calls.push("retry");
          retries.push(context);
        },
        onError: (context) => {
          calls.push("error");
          errors.push(context);
        },
      });

      const jobId = await queue.enqueue({ message: "hello" });

      await waitFor(() => errors.length === 1);
      await queue.stop();

      expect(calls).toEqual(["retry", "retry", "error"]);
      expect(retries.map((context) => context.nextRetryDelayMs)).toEqual([
        1, 2,
      ]);
      expect(retries.map((context) => context.retriesRemaining)).toEqual([
        1, 0,
      ]);
      expect(errors[0]?.job.id).toBe(jobId);
      expect(errors[0]?.totalAttempts).toBe(3);
      expect(errors[0]?.lastError).toBe("always fails");
      expect(errors[0]?.errorHistory.length).toBe(3);
    });

    test.concurrent("should report the default 1s backoff to onRetry", async () => {
      const redis = createMockRedis();
      const delays: number[] = [];

      const queue = new Queue({
        name: "test",
        redis,
        pollInterval: 1,
        handler: () => {
          throw new Error("fail");
        },
        onRetry: (context) => {
          delays.push(context.nextRetryDelayMs);
        },
      });

      await queue.enqueue({ message: "hello" });

      await waitFor(() => delays.length === 1);
      await queue.stop();

      expect(delays).toEqual([1000]);
    });

    test.concurrent("should run exactly up to concurrency handlers at once", async () => {
      const redis = createMockRedis();
      const gate = createGate();
      let active = 0;
      let maxActive = 0;
      let done = 0;

      const queue = new Queue({
        name: "test",
        redis,
        pollInterval: 1,
        concurrency: 2,
        handler: async () => {
          active++;
          maxActive = Math.max(maxActive, active);

          if (active === 2) gate.open();

          await gate.opened;
          await sleep(1);

          active--;
          done++;
        },
      });

      for (const message of ["1", "2", "3", "4"]) {
        await queue.enqueue({ message });
      }

      await waitFor(() => done === 4);
      await queue.stop();

      expect(maxActive).toBe(2);
    });

    test.concurrent("should abort the handler signal and fail the attempt on timeout", async () => {
      const redis = createMockRedis();
      const errors: ErrorContext<{ message: string }>[] = [];
      let abortedSignal = false;

      const queue = new Queue<{ message: string }>({
        name: "test",
        redis,
        retries: 0,
        pollInterval: 1,
        timeout: 20,
        handler: async (_data, signal) => {
          await new Promise((resolve) => {
            signal?.addEventListener("abort", resolve);
          });
          abortedSignal = true;
        },
        onError: (context) => {
          errors.push(context);
        },
      });

      await queue.enqueue({ message: "slow" });

      await waitFor(() => errors.length === 1);
      await waitFor(() => abortedSignal);
      await queue.stop();

      expect(errors[0]?.lastError).toBe("Job timeout after 20ms");
    });

    test.concurrent("should let stop() finish the in-flight job and claim no more", async () => {
      const redis = createMockRedis();
      const gate = createGate();
      const started: string[] = [];
      const finished: string[] = [];

      const queue = new Queue<{ message: string }>({
        name: "test",
        redis,
        pollInterval: 1,
        handler: async (data) => {
          started.push(data.message);
          await gate.opened;
          finished.push(data.message);
        },
      });

      await queue.enqueue({ message: "first" });
      await queue.enqueue({ message: "second" });
      await waitFor(() => started.length === 1);

      let stopResolved = false;
      const stopped = queue.stop().then(() => {
        stopResolved = true;
      });

      await sleep(5);
      expect(stopResolved).toBe(false);

      gate.open();
      await stopped;

      expect(finished).toEqual(["first"]);
      expect(started).toEqual(["first"]);
      expect(redis.getList("queue:test:jobs").length).toBe(1);
    });
  });

  describe("edge cases", () => {
    test.concurrent("should move malformed job to dead-letter queue on parse error", async () => {
      const redis = createMockRedis();
      const parseErrors: ParseErrorContext[] = [];

      const queue = new Queue({
        name: "test",
        redis,
        retries: 3,
        handler: () => {
          throw new Error("Handler should not be called");
        },
        onParseError: async (context) => {
          parseErrors.push(context);
        },
        pollInterval: 1,
      });

      const malformedData = '{"id":"test","incomplete';
      await redis.lpush("queue:test:jobs", malformedData);

      await waitFor(() => redis.getList("queue:test:dead-letter").length === 1);
      await queue.stop();

      const deadLetterQueue = redis.getList("queue:test:dead-letter");
      expect(deadLetterQueue.length).toBe(1);

      const firstEntry = deadLetterQueue[0];
      expect(firstEntry).toBeDefined();
      if (firstEntry) {
        const deadLetterEntry = JSON.parse(firstEntry);
        expect(deadLetterEntry.jobData).toBe(malformedData);
        expect(deadLetterEntry.parseError).toBeDefined();
        expect(deadLetterEntry.timestamp).toBeGreaterThan(0);
      }

      expect(parseErrors.length).toBe(1);
      const firstError = parseErrors[0];
      expect(firstError).toBeDefined();
      if (firstError) {
        expect(firstError.rawJobData).toBe(malformedData);
        expect(firstError.parseError).toBeDefined();
        expect(firstError.timestamp).toBeGreaterThan(0);
      }
    });

    test.concurrent("should continue processing valid jobs after malformed jobs", async () => {
      const redis = createMockRedis();
      const processed: string[] = [];
      const parseErrors: ParseErrorContext[] = [];

      const queue = new Queue<{ message: string }>({
        name: "test",
        redis,
        retries: 3,
        handler: async (data) => {
          processed.push(data.message);
        },
        onParseError: async (context) => {
          parseErrors.push(context);
        },
        pollInterval: 1,
      });

      await redis.lpush("queue:test:jobs", '{"bad": json}');
      await queue.enqueue({ message: "valid-1" });
      await redis.lpush("queue:test:jobs", "invalid json");
      await queue.enqueue({ message: "valid-2" });

      await waitFor(() => processed.length === 2 && parseErrors.length === 2);
      await queue.stop();

      expect(processed).toEqual(["valid-1", "valid-2"]);
      expect(redis.getList("queue:test:dead-letter").length).toBe(2);
    });

    test.concurrent("should ack an exhausted job when no onError is provided", async () => {
      const redis = createMockRedis();
      const succeeded: string[] = [];

      const queue = new Queue<{ message: string }>({
        name: "test",
        redis,
        retries: 0,
        pollInterval: 1,
        handler: (data) => {
          if (data.message === "fail") throw new Error("handler failed");
        },
        onSuccess: (job) => {
          succeeded.push(job.data.message);
        },
      });

      await queue.enqueue({ message: "fail" });
      await queue.enqueue({ message: "ok" });

      await waitFor(() => succeeded.length === 1);
      await queue.stop();

      expect(succeeded).toEqual(["ok"]);
      expect(redis.getList("queue:test:jobs")).toEqual([]);
      expect(redis.getZset("queue:test:retry")).toEqual([]);
      expect(redis.getZset("queue:test:inflight")).toEqual([]);
    });

    test.concurrent("keeps malformed payload in inflight when dead-letter write fails", async () => {
      const redis = createMockRedis();
      redis.setFailDeadLetterLpush(true);

      const queue = new Queue({
        name: "test",
        redis,
        retries: 3,
        handler: () => {},
        pollInterval: 1,
      });

      const malformedData = '{"id":"keep-me","incomplete":';
      await redis.lpush("queue:test:jobs", malformedData);

      await waitFor(() => redis.getDeadLetterWriteFailures() === 1);
      await queue.stop();

      expect(redis.getList("queue:test:dead-letter")).toEqual([]);
      expect(redis.getList("queue:test:jobs")).toEqual([]);
      expect(redis.getZset("queue:test:inflight")).toEqual([
        { score: expect.any(Number), member: malformedData },
      ]);
    });

    test.concurrent("acks claim when retry scheduling fails", async () => {
      const redis = createMockRedis();
      redis.setFailScheduleRetry(true);
      type RetryJob = { message: string };
      const errors: ErrorContext<RetryJob>[] = [];

      const queue = new Queue<RetryJob>({
        name: "test",
        redis,
        retries: 3,
        ...fastRetryQueueOptions,
        handler: () => {
          throw new Error("handler failed");
        },
        onError: (context) => {
          errors.push(context);
        },
      });

      await queue.enqueue({ message: "retry-me" });

      await waitFor(() => errors.length === 1);
      await queue.stop();

      expect(errors.length).toBe(1);
      expect(errors[0]?.lastError).toContain("Failed to schedule job retry");
      expect(redis.getZset("queue:test:retry")).toEqual([]);
      expect(redis.getList("queue:test:jobs")).toEqual([]);
      expect(redis.getZset("queue:test:inflight")).toEqual([]);
    });

    test.concurrent("acks claim when retry serialization fails", async () => {
      const redis = createMockRedis();
      type MutableJob = { message: string; self?: MutableJob };
      const errors: ErrorContext<MutableJob>[] = [];

      const queue = new Queue<MutableJob>({
        name: "test",
        redis,
        retries: 3,
        ...fastRetryQueueOptions,
        handler: (data) => {
          data.self = data;
          throw new Error("handler failed");
        },
        onError: (context) => {
          errors.push(context);
        },
      });

      await queue.enqueue({ message: "circular" });

      await waitFor(() => errors.length === 1);
      await queue.stop();

      expect(errors[0]?.lastError).toContain(
        "Failed to serialize job for retry",
      );
      expect(redis.getList("queue:test:jobs")).toEqual([]);
      expect(redis.getZset("queue:test:retry")).toEqual([]);
      expect(redis.getZset("queue:test:inflight")).toEqual([]);
    });
  });

  describe("durability", () => {
    let clock = 0;

    const advanceClock = (ms: number) => {
      clock += ms;
      setSystemTime(clock);
    };

    afterEach(() => {
      setSystemTime();
    });

    test("reclaim restores orphans and ignores stale lease ops", async () => {
      const redis = createMockRedis();
      clock = Date.now();
      setSystemTime(clock);

      const store = new QueueStore(redis, "lease", 1000);
      const raw =
        '{"id":"j1","data":{"message":"once"},"attempts":0,"maxRetries":3,"createdAt":1}';
      const nextRaw = raw.replace('"attempts":0', '"attempts":1');

      await store.enqueue(raw);
      const first = await store.claimNext();
      if (first.kind !== "claimed") throw new Error("expected claim");
      advanceClock(1100);
      await store.reclaimOne();
      await store.scheduleRetry(
        raw,
        nextRaw,
        Date.now() + 1000,
        first.visibleUntil,
      );
      expect(redis.getList("queue:lease:jobs")).toEqual([raw]);
      expect(redis.getZset("queue:lease:retry")).toEqual([]);

      const second = await store.claimNext();
      if (second.kind !== "claimed") throw new Error("expected second claim");
      await store.ack(raw, first.visibleUntil);
      expect(redis.getZset("queue:lease:inflight")).toEqual([
        { score: second.visibleUntil, member: raw },
      ]);
      await store.ack(raw, second.visibleUntil);

      await store.enqueue(raw);
      expect((await store.claimNext()).kind).toBe("claimed");
      advanceClock(1100);
      expect((await store.claimNext()).kind).toBe("claimed");
    });
  });
});
