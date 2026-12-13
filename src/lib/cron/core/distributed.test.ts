import {
  afterEach,
  describe,
  expect,
  jest,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { mightThrow } from "../../errors/index.js";
import { Cron, CronDistributed } from "./index.js";

type SetCall = {
  key: string;
  value: string;
  args: string[];
};

class MockRedisClient {
  private strings = new Map<string, string>();
  private expiresAt = new Map<string, number>();
  public setCalls: SetCall[] = [];
  private shouldFail = false;
  private forcedReturn: string | null | undefined;

  public setShouldFail(value: boolean) {
    this.shouldFail = value;
  }

  public forceNextSetReturn(value: string | null) {
    this.forcedReturn = value;
  }

  private sweep(key: string) {
    const exp = this.expiresAt.get(key);

    if (exp === undefined) return false;
    if (Date.now() < exp) return false;

    this.strings.delete(key);
    this.expiresAt.delete(key);
    return true;
  }

  public async set(
    key: string,
    value: string,
    mode?: string,
    ttl?: string | number,
    flag?: string,
  ) {
    if (this.shouldFail) {
      throw new Error("Redis connection error");
    }

    const args = [mode, ttl, flag].filter((v) => v !== undefined).map(String);
    this.setCalls.push({ key, value, args });

    if (this.forcedReturn !== undefined) {
      const ret = this.forcedReturn;
      this.forcedReturn = undefined;
      return ret;
    }

    this.sweep(key);

    const nx = args.includes("NX");
    const pxIndex = args.indexOf("PX");

    let ttlMs: number | null = null;

    if (pxIndex >= 0) {
      ttlMs = Number(args[pxIndex + 1]);
    }

    if (nx) {
      if (this.strings.has(key)) return null;
    }

    this.strings.set(key, value);

    if (ttlMs !== null) {
      this.expiresAt.set(key, Date.now() + ttlMs);
    } else {
      this.expiresAt.delete(key);
    }

    return "OK";
  }

  public async send(command: string, args: string[]) {
    if (command !== "SET") throw new Error(`Unsupported command: ${command}`);

    const [key = "", value = "", mode, ttl, flag] = args;

    return this.set(key, value, mode, ttl, flag);
  }

  public getLastSetCall() {
    return this.setCalls.at(-1) ?? null;
  }
}

const createMockRedis = () => new MockRedisClient();

const MINUTE_MS = 60_000;

// Replaces the scheduler so a test can fire a tick by calling the handler
// itself. The scheduled boundary is the start of the current minute, which is
// what Cron passes for the minute-aligned times these tests use.
const mockInProcessCron = (handlers: Array<() => Promise<void>>) => {
  return spyOn(Cron.prototype, "run").mockImplementation(function (this: Cron) {
    // biome-ignore lint/complexity/useLiteralKeys: options is private
    const { handler } = this["options"];

    handlers.push(async () => {
      const minuteStart = Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS;

      await handler(new Date(minuteStart));
    });
  });
};

const runTick = async (handler: (() => Promise<void>) | undefined) => {
  if (!handler) throw new Error("Expected cron handler to be registered");
  await handler();
};

const lockKeyTickMs = (key: string) => {
  const parts = key.split(":");
  return Number(parts.at(-1));
};

describe("CronDistributed", () => {
  afterEach(() => {
    setSystemTime();
  });

  describe("multi-replica deduplication", () => {
    test("should run handler only once when three replicas fire the same tick", async () => {
      setSystemTime(new Date(2027, 4, 8, 12, 0, 0));

      const redis = createMockRedis();
      let runs = 0;
      const handlers: Array<() => Promise<void>> = [];
      const cronSpy = mockInProcessCron(handlers);

      const replicas = ["replica-a", "replica-b", "replica-c"].map(
        (replicaId) =>
          new CronDistributed({
            name: "triplicate",
            schedule: "@minutely",
            handler: () => {
              runs++;
              return Promise.resolve();
            },
            redis,
            replicaId,
          }),
      );

      for (const replica of replicas) {
        replica.run();
      }

      await Promise.all(handlers.map((handler) => handler()));

      expect(runs).toBe(1);

      cronSpy.mockRestore();
    });

    test("should not deduplicate same job name when schedules differ", async () => {
      setSystemTime(new Date(2027, 4, 8, 12, 6, 0));

      const redis = createMockRedis();
      let runs = 0;
      const handlers: Array<() => Promise<void>> = [];
      const cronSpy = mockInProcessCron(handlers);

      const hourly = new CronDistributed({
        name: "same-tick-name",
        schedule: "@hourly",
        handler: () => {
          runs++;
          return Promise.resolve();
        },
        redis,
        replicaId: "replica-a",
      });

      const minutely = new CronDistributed({
        name: "same-tick-name",
        schedule: "@minutely",
        handler: () => {
          runs++;
          return Promise.resolve();
        },
        redis,
        replicaId: "replica-b",
      });

      hourly.run();
      minutely.run();

      await runTick(handlers[0]);
      await runTick(handlers[1]);

      expect(runs).toBe(2);

      cronSpy.mockRestore();
    });

    test("should deduplicate per job independently during concurrent multi-job ticks", async () => {
      setSystemTime(new Date(2027, 4, 8, 17, 10, 0));

      const redis = createMockRedis();
      const alphaRuns = { count: 0 };
      const betaRuns = { count: 0 };
      const handlers: Array<() => Promise<void>> = [];
      const cronSpy = mockInProcessCron(handlers);

      for (const replicaId of ["a1", "a2"]) {
        new CronDistributed({
          name: "alpha",
          schedule: "@minutely",
          handler: () => {
            alphaRuns.count++;
            return Promise.resolve();
          },
          redis,
          replicaId,
        }).run();
      }

      for (const replicaId of ["b1", "b2"]) {
        new CronDistributed({
          name: "beta",
          schedule: "@minutely",
          handler: () => {
            betaRuns.count++;
            return Promise.resolve();
          },
          redis,
          replicaId,
        }).run();
      }

      await Promise.all(handlers.map((handler) => handler()));

      expect(alphaRuns.count).toBe(1);
      expect(betaRuns.count).toBe(1);

      cronSpy.mockRestore();
    });
  });

  describe("lifecycle", () => {
    test("should expose job details and stop when leaving a using scope", () => {
      const job = new CronDistributed({
        name: "daily-report",
        schedule: "@daily",
        handler: () => Promise.resolve(),
        redis: createMockRedis(),
      });

      {
        using scoped = job;
        scoped.run();
        expect(job.getStatus()).toBe("running");
      }

      expect(job.getStatus()).toBe("idle");
      expect(job.getJobName()).toBe("daily-report");
      expect(job.getExpression()).toBe("0 0 * * *");
    });
  });

  describe("lock TTL", () => {
    test("should reject a lockTTL Redis would refuse", () => {
      for (const lockTTL of [Number.NaN, 0, -5, 1500.5, Infinity]) {
        const create = () =>
          new CronDistributed({
            name: "bad-ttl",
            schedule: "@minutely",
            lockTTL,
            handler: () => {},
            redis: createMockRedis(),
          });

        expect(create).toThrow(TypeError);
      }
    });
  });

  describe("error propagation", () => {
    test("should propagate redis SET failures", async () => {
      setSystemTime(new Date(2027, 4, 8, 12, 42, 0));

      const redis = createMockRedis();
      redis.setShouldFail(true);
      const handlers: Array<() => Promise<void>> = [];
      const cronSpy = mockInProcessCron(handlers);

      const job = new CronDistributed({
        name: "redis-error",
        schedule: "@minutely",
        handler: () => Promise.resolve(),
        redis,
        replicaId: "replica-a",
      });

      job.run();

      const [error] = await mightThrow(runTick(handlers[0]));

      if (!error) throw new Error("Expected redis SET to throw");
      expect(error.message).toBe("Redis connection error");

      cronSpy.mockRestore();
    });
  });

  describe("scheduler integration", () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    test("should lock the missed boundary when the machine wakes late", async () => {
      jest.useFakeTimers({ now: new Date(2027, 4, 8, 12, 0, 30) });

      const redis = createMockRedis();
      const boundary = new Date(2027, 4, 8, 13, 0, 0);
      const scheduled: Date[] = [];
      const job = new CronDistributed({
        name: "wake-late",
        schedule: "@hourly",
        handler: (scheduledAt) => {
          scheduled.push(scheduledAt);
        },
        redis,
        replicaId: "replica-a",
      });

      job.run();

      // The machine sleeps from 12:00 until 13:40.
      jest.setSystemTime(new Date(2027, 4, 8, 13, 40, 0));
      jest.advanceTimersByTime(1_000);

      for (let i = 0; i < 10; i++) {
        await Promise.resolve();
      }

      job.stop();

      expect(scheduled).toEqual([boundary]);

      const call = redis.getLastSetCall();
      if (!call) throw new Error("Expected redis SET call");

      expect(lockKeyTickMs(call.key)).toBe(boundary.getTime());
    });
  });

  describe("concurrent invocations", () => {
    test("should run handler only once when the same replica fires twice concurrently", async () => {
      setSystemTime(new Date(2027, 4, 8, 12, 50, 0));

      const redis = createMockRedis();
      let runs = 0;
      const handlers: Array<() => Promise<void>> = [];
      const cronSpy = mockInProcessCron(handlers);

      const job = new CronDistributed({
        name: "concurrent-same-replica",
        schedule: "@minutely",
        handler: () => {
          runs++;
          return Promise.resolve();
        },
        redis,
        replicaId: "replica-a",
      });

      job.run();

      const handler = handlers[0];
      if (!handler) throw new Error("Expected cron handler to be registered");

      await Promise.all([handler(), handler()]);

      expect(runs).toBe(1);

      cronSpy.mockRestore();
    });

    test("should use different lock keys across minute boundaries", async () => {
      const redis = createMockRedis();
      const handlers: Array<() => Promise<void>> = [];
      const cronSpy = mockInProcessCron(handlers);

      const job = new CronDistributed({
        name: "minute-boundary",
        schedule: "@minutely",
        handler: () => Promise.resolve(),
        redis,
        replicaId: "replica-a",
      });

      job.run();

      setSystemTime(new Date(2027, 4, 8, 12, 58, 0));
      await runTick(handlers[0]);
      const firstKey = redis.getLastSetCall()?.key;

      setSystemTime(new Date(2027, 4, 8, 12, 59, 0));
      await runTick(handlers[0]);
      const secondKey = redis.getLastSetCall()?.key;

      if (!firstKey || !secondKey) {
        throw new Error("Expected lock keys for both ticks");
      }

      expect(firstKey).not.toBe(secondKey);
      expect(lockKeyTickMs(firstKey)).not.toBe(lockKeyTickMs(secondKey));

      cronSpy.mockRestore();
    });
  });

  describe("lock key format", () => {
    test("should use cron:{name}:{expr}:{tickMs} lock keys with SET NX PX", async () => {
      setSystemTime(new Date(2027, 4, 8, 13, 0, 0));

      const redis = createMockRedis();
      const handlers: Array<() => Promise<void>> = [];
      const cronSpy = mockInProcessCron(handlers);

      const job = new CronDistributed({
        name: "lock-format",
        schedule: "@minutely",
        handler: () => Promise.resolve(),
        redis,
        replicaId: "replica-a",
      });

      job.run();
      await runTick(handlers[0]);

      const call = redis.getLastSetCall();
      if (!call) throw new Error("Expected redis SET call");

      expect(call.key.startsWith("cron:lock-format:* * * * *:")).toBe(true);
      expect(Number.isFinite(lockKeyTickMs(call.key))).toBe(true);
      expect(call.args).toContain("NX");
      expect(call.args).toContain("PX");

      cronSpy.mockRestore();
    });
  });

  describe("lock TTL edge cases", () => {
    test("should allow another replica after lockTTL when handler never resolves", async () => {
      setSystemTime(new Date(2027, 4, 8, 15, 12, 0));

      const redis = createMockRedis();
      let runs = 0;
      const handlers: Array<() => Promise<void>> = [];
      const cronSpy = mockInProcessCron(handlers);

      const hangForever = new Promise<void>(() => {});

      const leader = new CronDistributed({
        name: "ttl-hang",
        schedule: "@minutely",
        lockTTL: 50,
        handler: () => {
          runs++;
          return hangForever;
        },
        redis,
        replicaId: "leader",
      });

      const follower = new CronDistributed({
        name: "ttl-hang",
        schedule: "@minutely",
        lockTTL: 50,
        handler: () => {
          runs++;
          return Promise.resolve();
        },
        redis,
        replicaId: "follower",
      });

      leader.run();
      follower.run();

      void runTick(handlers[0]);
      await Promise.resolve();
      setSystemTime(new Date(2027, 4, 8, 15, 12, 0, 60));
      await runTick(handlers[1]);

      expect(runs).toBe(2);

      cronSpy.mockRestore();
    });
  });

  describe("redis non-OK responses", () => {
    test("should skip handler when redis SET returns null without throwing", async () => {
      setSystemTime(new Date(2027, 4, 8, 17, 0, 0));

      const redis = createMockRedis();
      let runs = 0;
      const handlers: Array<() => Promise<void>> = [];
      const cronSpy = mockInProcessCron(handlers);

      const winner = new CronDistributed({
        name: "redis-null",
        schedule: "@minutely",
        handler: () => {
          runs++;
          return Promise.resolve();
        },
        redis,
        replicaId: "winner",
      });

      const loser = new CronDistributed({
        name: "redis-null",
        schedule: "@minutely",
        handler: () => {
          runs++;
          return Promise.resolve();
        },
        redis,
        replicaId: "loser",
      });

      winner.run();
      loser.run();

      await runTick(handlers[0]);
      redis.forceNextSetReturn(null);
      await runTick(handlers[1]);

      expect(runs).toBe(1);

      cronSpy.mockRestore();
    });
  });
});
