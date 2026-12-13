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
  describe("constructor", () => {
    test("should throw an error for invalid cron expression", () => {
      const handler = () => Promise.resolve();

      expect(() => {
        new Cron({
          name: "invalid-job",
          schedule: "invalid",
          handler,
        }).run();
      }).toThrow(TypeError);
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

  describe("lifecycle methods", () => {
    test("should start and stop a cron job", () => {
      const handler = () => Promise.resolve();

      const cron = new Cron({
        name: "lifecycle-test",
        schedule: "0 0 * * *",
        handler,
      });

      expect(cron.getStatus()).toBe("idle");

      cron.run();
      expect(cron.getStatus()).toBe("running");

      cron.stop();
      expect(cron.getStatus()).toBe("idle");
    });

    test("should handle multiple start calls gracefully without creating multiple jobs", () => {
      const handler = () => Promise.resolve();

      const cron = new Cron({
        name: "multi-start",
        schedule: "0 0 * * *",
        handler,
      });

      cron.run();
      expect(cron.getStatus()).toBe("running");

      cron.run();
      expect(cron.getStatus()).toBe("running");

      cron.run();
      expect(cron.getStatus()).toBe("running");

      cron.stop();
      expect(cron.getStatus()).toBe("idle");
    });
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
  });

  describe("aliases", () => {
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
      expect(() => cron.run()).not.toThrow();

      cron.stop();
    });
  });

  describe("Dispose API", () => {
    test("should stop a job when leaving a using scope", () => {
      const job = new Cron({
        name: "disposable",
        schedule: "@minutely",
        handler: () => {},
      });

      {
        using scoped = job;
        scoped.run();
        expect(job.getStatus()).toBe("running");
      }

      expect(job.getStatus()).toBe("idle");
      expect(job.getJobName()).toBe("disposable");
    });
  });

  describe("next() search horizon", () => {
    test("should find next run when using a past starting date", () => {
      const cron = new Cron({
        name: "daily-horizon-from-the-past",
        schedule: "@daily",
        handler: () => Promise.resolve(),
      });

      const next = cron.next(new Date(2026, 4, 8));
      if (!next) throw new Error("Expected next run to be found");

      expect(next.getFullYear()).toBe(2026);
      expect(next.getMonth()).toBe(4);
      expect(next.getDate()).toBe(9);
    });

    test("should find next run for leap day schedule beyond 366 days", () => {
      // "0 0 29 2 *" = midnight on Feb 29 (leap day)
      // Next Feb 29 from 2026-03-01 is 2028-02-29 (~730 days away)
      const cron = new Cron({
        name: "leap-day",
        schedule: "0 0 29 2 *",
        handler: () => Promise.resolve(),
      });

      const next = cron.next();
      expect(next).not.toBeNull();
    });

    test("should return null when no match is found", () => {
      const cron = new Cron({
        name: "leap-day",
        schedule: "0 0 31 2 *",
        handler: () => Promise.resolve(),
      });

      const next = cron.next();
      expect(next).toBeNull();
    });
  });
});

describe("CronOS", () => {
  test("should compute the next run", () => {
    const job = new CronOS({
      name: "monthly-job",
      schedule: "@monthly",
      path: "./worker.ts",
    });

    const next = job.next(new Date(2020, 0, 10));
    if (!next) throw new Error("Expected next run to be found");

    expect(next).toEqual(new Date("2020-02-01T00:00:00.000Z"));
  });

  test("run should register the resolved expression as an OS-level cron job", async () => {
    const cronSpy = spyOn(Bun, "cron").mockResolvedValue(undefined);

    const job = new CronOS({
      name: "os-job",
      schedule: "@daily",
      path: "./worker.ts",
    });

    try {
      await job.run();

      expect(job.getJobName()).toBe("os-job");
      expect(job.getExpression()).toBe("0 0 * * *");
      expect(cronSpy).toHaveBeenCalledWith(
        "./worker.ts",
        "0 0 * * *",
        "os-job",
      );
    } finally {
      cronSpy.mockRestore();
    }
  });

  test("stop should remove the OS-level cron job by name", async () => {
    const removeSpy = spyOn(Bun.cron, "remove").mockResolvedValue(undefined);

    const job = new CronOS({
      name: "os-job",
      schedule: "@daily",
      path: "./worker.ts",
    });

    try {
      await job.stop();

      expect(removeSpy).toHaveBeenCalledWith("os-job");
    } finally {
      removeSpy.mockRestore();
    }
  });
});
