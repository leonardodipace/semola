import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { Queue } from "./index.js";
import { QueueStore } from "./store.js";
import type { ErrorContext, ParseErrorContext } from "./types.js";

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

      await waitForRetryProcessing();

      expect(attempts).toBe(3);
      expect(errorJobs).toContain(jobId);

      await queue.stop();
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
        pollInterval: 10,
      });

      const malformedData = '{"id":"test","incomplete';
      await redis.lpush("queue:test:jobs", malformedData);

      await sleep(100);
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
