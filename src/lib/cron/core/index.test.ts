import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  spyOn,
  test,
} from "bun:test";
import { Cron, CronOS } from "./index.js";

const createDeferred = () => {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
};

const flushPromises = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
};

describe("Cron", () => {
  test("should throw on run for an unknown alias and stay idle", () => {
    const cron = new Cron({
      name: "invalid-alias",
      schedule: "@invalid-alias",
      handler: () => Promise.resolve(),
    });

    expect(() => cron.run()).toThrow(TypeError);
    expect(cron.getStatus()).toBe("idle");
  });

  test("should maintain status correctly through transitions", () => {
    const cron = new Cron({
      name: "state-test",
      schedule: "0 0 * * *",
      handler: () => Promise.resolve(),
    });

    expect(cron.getStatus()).toBe("idle");

    cron.run();
    expect(cron.getStatus()).toBe("running");

    cron.run();
    expect(cron.getStatus()).toBe("running");

    cron.stop();
    expect(cron.getStatus()).toBe("idle");

    cron.stop();
    expect(cron.getStatus()).toBe("idle");
  });

  describe("scheduling", () => {
    beforeEach(() => {
      jest.useFakeTimers({ now: new Date(2026, 10, 8, 12, 0, 30) });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    test("should fire the handler at every matching minute", async () => {
      let calls = 0;
      const cron = new Cron({
        name: "every-minute",
        schedule: "* * * * *",
        handler: () => {
          calls++;
        },
      });

      cron.run();

      jest.advanceTimersByTime(29_999);
      await flushPromises();
      expect(calls).toBe(0);

      jest.advanceTimersByTime(1);
      await flushPromises();
      expect(calls).toBe(1);

      jest.advanceTimersByTime(60_000);
      await flushPromises();
      expect(calls).toBe(2);

      cron.stop();
    });

    test("should not fire again after stop", async () => {
      let calls = 0;
      const cron = new Cron({
        name: "stopped",
        schedule: "* * * * *",
        handler: () => {
          calls++;
        },
      });

      cron.run();
      cron.stop();

      jest.advanceTimersByTime(180_000);
      await flushPromises();

      expect(calls).toBe(0);
      expect(jest.getTimerCount()).toBe(0);
    });

    test("should not start the next run until a slow handler settles", async () => {
      const gate = createDeferred();
      let calls = 0;
      const cron = new Cron({
        name: "slow",
        schedule: "* * * * *",
        handler: () => {
          calls++;

          return gate.promise;
        },
      });

      cron.run();

      // Handler starts at 12:01:00 and is still running at 12:03:30.
      jest.advanceTimersByTime(30_000);
      jest.advanceTimersByTime(150_000);
      await flushPromises();
      expect(calls).toBe(1);

      gate.resolve();
      await flushPromises();

      // Overrun boundaries are skipped: the next run is 12:04:00.
      jest.advanceTimersByTime(29_999);
      await flushPromises();
      expect(calls).toBe(1);

      jest.advanceTimersByTime(1);
      await flushPromises();
      expect(calls).toBe(2);

      cron.stop();
    });

    test("should not overlap a handler still running across a restart", async () => {
      const gate = createDeferred();
      let calls = 0;
      const cron = new Cron({
        name: "restart-in-flight",
        schedule: "* * * * *",
        handler: () => {
          calls++;

          return gate.promise;
        },
      });

      cron.run();
      jest.advanceTimersByTime(30_000);
      cron.stop();
      cron.run();

      jest.advanceTimersByTime(60_000);
      await flushPromises();
      expect(calls).toBe(1);

      gate.resolve();
      await flushPromises();

      expect(jest.getTimerCount()).toBe(1);

      cron.stop();
    });

    test("should fire after the clock jumps past the boundary", async () => {
      let calls = 0;
      const cron = new Cron({
        name: "clock-jump",
        schedule: "0 9 * * *",
        handler: () => {
          calls++;
        },
      });

      cron.run();

      // The machine sleeps from 12:00 until 10:00 the next day.
      jest.setSystemTime(new Date(2026, 10, 9, 10, 0, 0));
      jest.advanceTimersByTime(1_000);
      await flushPromises();

      expect(calls).toBe(1);

      cron.stop();
    });

    test("should keep the schedule when the handler changes its date", async () => {
      let calls = 0;
      const cron = new Cron({
        name: "mutating-handler",
        schedule: "* * * * *",
        handler: (scheduledAt) => {
          calls++;
          scheduledAt.setHours(scheduledAt.getHours() + 1);
        },
      });

      cron.run();
      jest.advanceTimersByTime(30_000);
      await flushPromises();
      expect(calls).toBe(1);

      jest.advanceTimersByTime(60_000);
      await flushPromises();
      expect(calls).toBe(2);

      cron.stop();
    });

    test("should not repeat a boundary when the clock steps back during the handler", async () => {
      let calls = 0;
      const cron = new Cron({
        name: "clock-back",
        schedule: "* * * * *",
        handler: () => {
          calls++;

          // NTP moves the clock back 2s while the 12:01:00 run is handled.
          jest.setSystemTime(new Date(2026, 10, 8, 12, 0, 59));
        },
      });

      cron.run();
      jest.advanceTimersByTime(30_000);
      await flushPromises();
      expect(calls).toBe(1);

      jest.advanceTimersByTime(2_000);
      await flushPromises();
      expect(calls).toBe(1);

      cron.stop();
    });

    test("should throw on run when the schedule never matches", () => {
      const cron = new Cron({
        name: "never",
        schedule: "0 0 31 2 *",
        handler: () => {},
      });

      expect(() => cron.run()).toThrow(TypeError);
      expect(cron.getStatus()).toBe("idle");
    });
  });

  describe("expression", () => {
    test("should normalize whitespace in raw expressions", () => {
      const cron = new Cron({
        name: "spaced",
        schedule: "  0\t9  * * 1-5\n",
        handler: () => {},
      });

      expect(cron.getExpression()).toBe("0 9 * * 1-5");
    });

    test("should read aliases regardless of case and padding", () => {
      const cron = new Cron({
        name: "padded",
        schedule: " @Daily ",
        handler: () => Promise.resolve(),
      });

      expect(cron.getExpression()).toBe("0 0 * * *");
    });

    test("should resolve every alias to its expression", () => {
      const aliases = {
        "@yearly": "0 0 1 1 *",
        "@annually": "0 0 1 1 *",
        "@monthly": "0 0 1 * *",
        "@weekly": "0 0 * * 0",
        "@daily": "0 0 * * *",
        "@midnight": "0 0 * * *",
        "@hourly": "0 * * * *",
        "@minutely": "* * * * *",
      };

      for (const [schedule, expression] of Object.entries(aliases)) {
        const cron = new Cron({ name: schedule, schedule, handler: () => {} });

        expect(cron.getExpression()).toBe(expression);
      }
    });
  });

  describe("next()", () => {
    test("should find next run for leap day schedule beyond 366 days, from now by default", () => {
      const cron = new Cron({
        name: "leap-day",
        schedule: "0 0 29 2 *",
        handler: () => Promise.resolve(),
      });

      expect(cron.next(new Date(2026, 2, 1))).toEqual(new Date(2028, 1, 29));

      jest.setSystemTime(new Date(2028, 1, 28));

      try {
        expect(cron.next()).toEqual(new Date(2028, 1, 29));
      } finally {
        jest.setSystemTime();
      }
    });
  });

  test("should stop a job when disposed", () => {
    const job = new Cron({
      name: "disposable",
      schedule: "@minutely",
      handler: async () => Promise.resolve(),
    });

    {
      using scoped = job;
      scoped.run();
      expect(scoped.getStatus()).toBe("running");
    }

    expect(job.getStatus()).toBe("idle");
  });
});

describe("CronOS", () => {
  test("should expose job name, resolved expression and next run", () => {
    const job = new CronOS({
      name: "monthly-job",
      schedule: "@monthly",
      path: "./worker.ts",
    });

    expect(job.getJobName()).toBe("monthly-job");
    expect(job.getExpression()).toBe("0 0 1 * *");
    expect(job.next(new Date(2020, 0, 10))).toEqual(
      new Date("2020-02-01T00:00:00.000Z"),
    );
  });

  test("run should register an OS-level cron job with the resolved expression", async () => {
    const cronSpy = spyOn(Bun, "cron").mockResolvedValue(undefined);

    const job = new CronOS({
      name: "os-job",
      schedule: "@daily",
      path: "./worker.ts",
    });

    await job.run();

    expect(cronSpy).toHaveBeenCalledWith("./worker.ts", "0 0 * * *", "os-job");

    cronSpy.mockRestore();
  });

  test("stop should remove the OS-level cron job", async () => {
    const removeSpy = spyOn(Bun.cron, "remove").mockResolvedValue(undefined);
    const job = new CronOS({
      name: "os-job",
      schedule: "@daily",
      path: "./worker.ts",
    });

    await job.stop();

    expect(removeSpy).toHaveBeenCalledWith("os-job");
    removeSpy.mockRestore();
  });
});
