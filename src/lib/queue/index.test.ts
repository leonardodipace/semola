import { describe, expect, test } from "bun:test";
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

  public setShouldFail(value: boolean) {
    this.shouldFail = value;
  }

  public setFailDeadLetterLpush(value: boolean) {
    this.failDeadLetterLpush = value;
  }

  public setFailScheduleRetry(value: boolean) {
    this.failScheduleRetry = value;
  }

  public async lpush(key: string, value: string) {
    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

    if (this.failDeadLetterLpush && key.includes(":dead-letter")) {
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

const waitForRetryProcessing = () => sleep(50);

describe("Queue", () => {
  describe("enqueue", () => {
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
    test.concurrent("should process jobs in FIFO order", async () => {
      const redis = createMockRedis();
      const processed: string[] = [];

      const handler = (data: { message: string }) => {
        processed.push(data.message);
      };

      const queue = new Queue({ name: "test", redis, retries: 3, handler });

      await queue.enqueue({ message: "first" });
      await queue.enqueue({ message: "second" });
      await queue.enqueue({ message: "third" });

      await sleep(500);

      expect(processed).toEqual(["first", "second", "third"]);

      await queue.stop();
    });

    test.concurrent("should call onSuccess callback on successful processing", async () => {
      const redis = createMockRedis();

      const handler = () => {};

      const successJobs: string[] = [];

      const onSuccess = (job: { id: string }) => {
        successJobs.push(job.id);
      };

      const queue = new Queue({
        name: "test",
        redis,
        retries: 3,
        handler,
        onSuccess,
      });

      const jobId = await queue.enqueue({ message: "hello" });

      await sleep(200);

      expect(jobId).toBeString();
      expect(successJobs).toContain(jobId);

      await queue.stop();
    });

    test.concurrent("should not call onRetry when job succeeds on first try", async () => {
      const redis = createMockRedis();

      const handler = () => {};

      const retryJobs: string[] = [];

      const onRetry = (context: RetryContext<{ message: string }>) => {
        retryJobs.push(context.job.id);
      };

      const successJobs: string[] = [];

      const onSuccess = (job: { id: string }) => {
        successJobs.push(job.id);
      };

      const queue = new Queue({
        name: "test",
        redis,
        retries: 3,
        handler,
        onRetry,
        onSuccess,
      });

      const jobId = await queue.enqueue({ message: "hello" });

      await sleep(200);

      expect(retryJobs.length).toBe(0);
      expect(successJobs).toContain(jobId);

      await queue.stop();
    });

    test.concurrent("reports default backoff delay in onRetry context", async () => {
      const redis = createMockRedis();
      const retryDelays: number[] = [];

      const queue = new Queue({
        name: "test",
        redis,
        retries: 3,
        pollInterval: 1,
        handler: () => {
          throw new Error("fail");
        },
        onRetry: (context) => {
          retryDelays.push(context.nextRetryDelayMs);
        },
      });

      await queue.enqueue({ message: "hello" });

      await sleep(20);
      await queue.stop();

      expect(retryDelays[0]).toBe(1000);
    });

    test.concurrent("should retry with exponential backoff then call onError when retries are exhausted", async () => {
      const redis = createMockRedis();
      let attempts = 0;

      const handler = () => {
        attempts++;
        throw new Error(`Attempt ${attempts} failed`);
      };

      const retryContexts: RetryContext<{ message: string }>[] = [];
      const errorContexts: ErrorContext<{ message: string }>[] = [];

      const queue = new Queue<{ message: string }>({
        name: "test",
        redis,
        retries: 2,
        ...fastRetryQueueOptions,
        handler,
        onRetry: (context) => {
          retryContexts.push(context);
        },
        onError: (context) => {
          errorContexts.push(context);
        },
      });

      const jobId = await queue.enqueue({ message: "hello" });

      await waitForRetryProcessing();

      expect(attempts).toBe(3);

      expect(retryContexts.length).toBe(2);
      expect(retryContexts[0]?.job.id).toBe(jobId);
      expect(retryContexts[0]?.job.attempts).toBe(1);
      expect(retryContexts[0]?.error).toBe("Attempt 1 failed");
      expect(retryContexts[0]?.nextRetryDelayMs).toBe(1);
      expect(retryContexts[0]?.retriesRemaining).toBe(1);
      expect(retryContexts[1]?.job.attempts).toBe(2);
      expect(retryContexts[1]?.nextRetryDelayMs).toBe(2);
      expect(retryContexts[1]?.retriesRemaining).toBe(0);

      expect(errorContexts.length).toBe(1);
      expect(errorContexts[0]?.job.id).toBe(jobId);
      expect(errorContexts[0]?.lastError).toBe("Attempt 3 failed");
      expect(errorContexts[0]?.totalAttempts).toBe(3);
      expect(errorContexts[0]?.totalDurationMs).toBeGreaterThan(0);
      expect(
        errorContexts[0]?.errorHistory.map((entry) => entry.error),
      ).toEqual(["Attempt 1 failed", "Attempt 2 failed", "Attempt 3 failed"]);

      await queue.stop();
    });

    test.concurrent("waits the backoff delay between retries", async () => {
      const redis = createMockRedis();
      const attemptTimestamps: number[] = [];

      const handler = () => {
        attemptTimestamps.push(Date.now());
        throw new Error("failed");
      };

      const queue = new Queue({
        name: "test",
        redis,
        retries: 2,
        ...fastRetryQueueOptions,
        handler,
      });

      await queue.enqueue({ message: "hello" });

      await waitForRetryProcessing();
      await queue.stop();

      const [first = 0, second = 0, third = 0] = attemptTimestamps;

      expect(attemptTimestamps.length).toBe(3);
      expect(second - first).toBeGreaterThanOrEqual(1);
      expect(third - second).toBeGreaterThanOrEqual(2);
    });

    test.concurrent("should handle job timeout", async () => {
      const redis = createMockRedis();
      let attempts = 0;
      const signalStates: boolean[] = [];

      const handler = async (_data: unknown, signal?: AbortSignal) => {
        attempts++;
        signalStates.push(signal?.aborted ?? false);
        await sleep(500);
        signalStates.push(signal?.aborted ?? false);
      };

      const errorJobs: string[] = [];

      const onError = (context: ErrorContext<{ message: string }>) => {
        errorJobs.push(context.job.id);
      };

      const queue = new Queue({
        name: "test",
        redis,
        retries: 1,
        ...fastRetryQueueOptions,
        handler,
        timeout: 100,
        onError,
      });

      const jobId = await queue.enqueue({ message: "hello" });

      await sleep(700);

      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(errorJobs).toContain(jobId);
      expect(signalStates[0]).toBe(false);
      expect(signalStates.some((state) => state === true)).toBe(true);

      await queue.stop();
    });

    test.concurrent("should respect concurrency limits", async () => {
      const redis = createMockRedis();
      let maxConcurrent = 0;
      let currentConcurrent = 0;

      const handler = async () => {
        currentConcurrent++;
        maxConcurrent = Math.max(maxConcurrent, currentConcurrent);
        await sleep(50);
        currentConcurrent--;
      };

      const queue = new Queue({
        name: "test",
        redis,
        retries: 1,
        handler,
        concurrency: 2,
      });

      await queue.enqueue({ message: "1" });
      await queue.enqueue({ message: "2" });
      await queue.enqueue({ message: "3" });
      await queue.enqueue({ message: "4" });

      await sleep(500);

      expect(maxConcurrent).toBe(2);

      await queue.stop();
    });
  });

  describe("lifecycle", () => {
    test.concurrent("should stop processing after stop() is called", async () => {
      const redis = createMockRedis();
      const processed: string[] = [];

      const handler = (data: { message: string }) => {
        processed.push(data.message);
      };

      const queue = new Queue({ name: "test", redis, retries: 3, handler });

      await queue.enqueue({ message: "first" });

      await sleep(200);

      await queue.stop();

      await queue.enqueue({ message: "second" });

      await sleep(200);

      expect(processed).toContain("first");
      expect(processed).not.toContain("second");
    });

    test.concurrent("should wait for in-flight jobs on stop", async () => {
      const redis = createMockRedis();
      const processed: string[] = [];
      let markStarted = () => {};
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });

      const handler = async (data: { message: string }) => {
        markStarted();
        await sleep(50);
        processed.push(data.message);
      };

      const queue = new Queue({
        name: "test",
        redis,
        retries: 1,
        pollInterval: 1,
        handler,
      });

      await queue.enqueue({ message: "job1" });
      await started;
      await queue.stop();

      expect(processed).toEqual(["job1"]);
    });
  });

  describe("malformed jobs", () => {
    test.concurrent("should move malformed job to dead-letter queue and call onParseError", async () => {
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
        pollInterval: 10,
      });

      const malformedData = '{"bad": json}';
      let expectedParseError = "";
      try {
        JSON.parse(malformedData);
      } catch (error) {
        expectedParseError = (error as Error).message;
      }

      await redis.lpush("queue:test:jobs", malformedData);

      await sleep(100);
      await queue.stop();

      expect(parseErrors.length).toBe(1);
      expect(parseErrors[0]?.rawJobData).toBe(malformedData);
      expect(parseErrors[0]?.parseError).toBe(expectedParseError);
      expect(parseErrors[0]?.timestamp).toBeGreaterThan(0);

      const deadLetter = redis.getList("queue:test:dead-letter");
      expect(deadLetter.length).toBe(1);

      const deadLetterEntry = JSON.parse(deadLetter[0] ?? "{}");
      expect(deadLetterEntry.jobData).toBe(malformedData);
      expect(deadLetterEntry.parseError).toBe(expectedParseError);
      expect(deadLetterEntry.timestamp).toBeGreaterThan(0);
      expect(redis.getZset("queue:test:inflight")).toEqual([]);
    });

    test.concurrent("should continue processing valid jobs after malformed jobs", async () => {
      const redis = createMockRedis();
      const processed: Array<{ message: string }> = [];

      const queue = new Queue<{ message: string }>({
        name: "test",
        redis,
        retries: 3,
        handler: async (data) => {
          processed.push(data);
        },
        pollInterval: 10,
      });

      await redis.lpush("queue:test:jobs", '{"bad": json}');
      await queue.enqueue({ message: "valid-1" });
      await redis.lpush("queue:test:jobs", "invalid json");
      await queue.enqueue({ message: "valid-2" });

      await sleep(200);
      await queue.stop();

      expect(processed).toEqual([
        { message: "valid-1" },
        { message: "valid-2" },
      ]);
      expect(redis.getList("queue:test:dead-letter").length).toBe(2);
    });

    test.concurrent("keeps malformed payload in inflight when dead-letter write fails", async () => {
      const redis = createMockRedis();
      redis.setFailDeadLetterLpush(true);

      const queue = new Queue({
        name: "test",
        redis,
        retries: 3,
        handler: () => {},
        pollInterval: 10,
      });

      const malformedData = '{"id":"keep-me","incomplete":';
      await redis.lpush("queue:test:jobs", malformedData);

      await sleep(100);
      await queue.stop();

      expect(redis.getList("queue:test:dead-letter")).toEqual([]);
      expect(redis.getList("queue:test:jobs")).toEqual([]);
      expect(redis.getZset("queue:test:inflight")).toEqual([
        { score: expect.any(Number), member: malformedData },
      ]);
    });
  });

  describe("retry failures", () => {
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

      await waitForRetryProcessing();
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

      await waitForRetryProcessing();
      await queue.stop();

      expect(errors.length).toBe(1);
      expect(errors[0]?.lastError).toContain(
        "Failed to serialize job for retry",
      );
      expect(redis.getList("queue:test:jobs")).toEqual([]);
      expect(redis.getZset("queue:test:retry")).toEqual([]);
      expect(redis.getZset("queue:test:inflight")).toEqual([]);
    });
  });

  describe("durability", () => {
    test.concurrent("reclaim restores orphans and ignores stale lease ops", async () => {
      const redis = createMockRedis();
      const store = new QueueStore(redis, "lease", 1000);
      const raw =
        '{"id":"j1","data":{"message":"once"},"attempts":0,"maxRetries":3,"createdAt":1}';
      const nextRaw = raw.replace('"attempts":0', '"attempts":1');

      await store.enqueue(raw);
      const first = await store.claimNext();
      if (first.kind !== "claimed") throw new Error("expected claim");
      await sleep(1100);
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
      await sleep(1100);
      expect((await store.claimNext()).kind).toBe("claimed");
    });
  });
});
