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

  public setShouldFail(value: boolean) {
    this.shouldFail = value;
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

  test("should expose name, expression and status through run and stop", () => {
    const job = new CronDistributed({
      name: "daily-report",
      schedule: "@daily",
      handler: () => Promise.resolve(),
      redis: createMockRedis(),
    });

    expect(job.getJobName()).toBe("daily-report");
    expect(job.getExpression()).toBe("0 0 * * *");
    expect(job.getStatus()).toBe("idle");

    job.run();
    expect(job.getStatus()).toBe("running");

    job.stop();
    expect(job.getStatus()).toBe("idle");
  });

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

  test("should lock cron:{name}:{expr}:{tickMs} with SET NX PX lockTTL and the replicaId", async () => {
    const tick = new Date(2027, 4, 8, 13, 0, 0);
    setSystemTime(tick);

    const redis = createMockRedis();
    const handlers: Array<() => Promise<void>> = [];
    const cronSpy = mockInProcessCron(handlers);

    const job = new CronDistributed({
      name: "lock-format",
      schedule: "@minutely",
      lockTTL: 1234,
      handler: () => Promise.resolve(),
      redis,
      replicaId: "pod-7",
    });

    job.run();
    await runTick(handlers[0]);

    expect(redis.getLastSetCall()).toEqual({
      key: `cron:lock-format:* * * * *:${tick.getTime()}`,
      value: "pod-7",
      args: ["PX", "1234", "NX"],
    });

    cronSpy.mockRestore();
  });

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
});
